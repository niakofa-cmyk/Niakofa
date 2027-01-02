import Stripe from "stripe";
import {
  db,
  paymentTransactionsTable,
  requestCancellationSettlementsTable,
  requestsTable,
  stripeAccountsTable,
  usersTable,
} from "@workspace/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  CANCELLATION_POLICY_VERSION,
  calculateCancellationSettlement,
  isArrivalVerified,
  type CancellationActor,
  type CancellationPolicyResult,
} from "./cancellation-policy";
import { addCancellationBusinessDays } from "./business-days";
import { resolveRequestPaymentType } from "./request-payment-type";
import { refundImmediatePaymentForRequest, type RequestRefundResult } from "./request-refund";
import { payHelperFromPool, reverseCancellationPoolPayout } from "./community-pool";
import { enqueuePayoutRetry } from "./queue";
import { logger } from "./logger";
import { getStripeSecretKey } from "./stripe-config";
import { assertMoneyMovementEnabled, isMoneyMovementEnabled } from "./launch-flags";

/**
 * RETIRED (§11 item 6, free mutual-aid model): cancellation money penalties
 * are removed server-side. There is no switch that can enable them — a
 * cancellation never withholds a fee, never pays an arrival/no-show fee, and
 * a requester cancellation always refunds in full. The settlement functions
 * below that resolve or dispute held rows serve ONLY settlement rows created
 * before this retirement; settleRequestCancellation can no longer create
 * such rows (every new settlement is recorded as "fees_disabled").
 */

export interface SettlementRequest {
  id: number;
  title: string;
  status: string;
  urgency: string;
  payment_type: string | null;
  pay_it_forward_amount: number | null;
  requester_id: number;
  helper_id: number | null;
  hub_id?: number | null;
  lat?: number | null;
  lng?: number | null;
  arrived_at?: Date | null;
  work_started_at?: Date | null;
  arrival_lat?: number | null;
  arrival_lng?: number | null;
  no_show_notified_at?: Date | null;
  cancellation_policy_version?: string | null;
  travel_authorization_status?: string | null;
  travel_authorization_intent_id?: string | null;
  travel_authorization_max_cents?: number | null;
  travel_authorization_captured_cents?: number | null;
  travel_authorization_required?: boolean | null;
  travel_authorization_expires_at?: Date | null;
}

export interface SettleCancellationInput {
  request: SettlementRequest;
  actor: CancellationActor;
  reason?: string;
  now?: Date;
  stripeClient?: Stripe;
}

export interface SettleCancellationOutput {
  policy: CancellationPolicyResult;
  settlementKey: string;
  duplicate: boolean;
  status: string;
  refund: RequestRefundResult;
  stripeTransferId?: string;
  travelStripeTransferId?: string;
}

const noRefund = (): RequestRefundResult => ({ refunded: 0, failed: 0, amount: 0 });
const paymentTypeOf = (request: SettlementRequest) =>
  resolveRequestPaymentType(request.payment_type as "immediate" | "pay_it_forward" | "goodwill" | null);

async function releaseUnusedTravelAuthorization(request: SettlementRequest, stripeClient?: Stripe): Promise<void> {
  const intentId = request.travel_authorization_intent_id;
  if (!intentId || paymentTypeOf(request) !== "immediate") return;
  if (request.travel_authorization_status === "captured" || request.travel_authorization_status === "released") return;
  if (!isMoneyMovementEnabled()) return;
  const key = getStripeSecretKey();
  if (!stripeClient && !key) return;
  const stripe = stripeClient ?? new Stripe(key!, { apiVersion: "2024-06-20" as Stripe.LatestApiVersion });
  try {
    const intent = await stripe.paymentIntents.retrieve(intentId);
    if (
      intent.status === "requires_capture" ||
      intent.status === "requires_action" ||
      intent.status === "requires_confirmation" ||
      intent.status === "requires_payment_method"
    ) {
      await stripe.paymentIntents.cancel(intent.id, {}, {
        idempotencyKey: `release-cancellation-authorization:${request.id}`,
      });
    } else if (intent.status === "succeeded") {
      await db.update(requestsTable)
        .set({ travel_authorization_status: "captured", updated_at: new Date() })
        .where(eq(requestsTable.id, request.id));
      return;
    }
    await db.update(requestsTable)
      .set({ travel_authorization_status: "released", updated_at: new Date() })
      .where(and(
        eq(requestsTable.id, request.id),
        eq(requestsTable.travel_authorization_intent_id, intentId),
        inArray(requestsTable.travel_authorization_status, ["pending", "authorized", "partially_captured"]),
      ));
  } catch (err) {
    logger.error({ err, request_id: request.id }, "cancellation-settlement: unused card authorization release failed");
  }
}

async function fundedCentsFor(requestId: number): Promise<number> {
  const paid = await db
    .select({ amount: paymentTransactionsTable.amount, refunded: paymentTransactionsTable.amount_refunded })
    .from(paymentTransactionsTable)
    .where(and(
      eq(paymentTransactionsTable.request_id, requestId),
      eq(paymentTransactionsTable.payment_type, "immediate"),
      eq(paymentTransactionsTable.state, "completed"),
    ));
  return paid.reduce((sum, r) => sum + Math.max(0, Math.round((r.amount - (r.refunded ?? 0)) * 100)), 0);
}

/**
 * Moves the money for a decided settlement. The helper is paid first: once a
 * partial refund webhook lands the payment no longer reads as "completed" and
 * the payout funding gate would hold the transfer.
 */
async function moveMoney(input: {
  request: SettlementRequest;
  settlementKey: string;
  reason: string;
  helperCents: number;
  refundCents: number;
  fundedCents: number;
  allowanceCents: number;
  travelAuthorizationIntentId?: string | null;
  preserveTravelAuthorization?: boolean;
  payoutOperationKey?: string;
  stripeClient?: Stripe;
}): Promise<{ status: "settled" | "payout_pending" | "failed"; refund: RequestRefundResult; stripeTransferId?: string; travelStripeTransferId?: string }> {
  const { request, helperCents, refundCents, fundedCents, allowanceCents } = input;
  const paymentType = paymentTypeOf(request);
  let stripeTransferId: string | undefined;
  let travelStripeTransferId: string | undefined;
  let payoutPending = false;
  if (helperCents + allowanceCents > 0 && request.helper_id == null) {
    return { status: "failed", refund: noRefund() };
  }

  if (paymentType === "immediate" && allowanceCents > 0) {
    const stripe = input.stripeClient ?? (getStripeSecretKey()
      ? new Stripe(getStripeSecretKey()!, { apiVersion: "2024-06-20" as Stripe.LatestApiVersion })
      : null);
    if (
      !stripe ||
      !input.travelAuthorizationIntentId ||
      !["authorized", "partially_captured"].includes(request.travel_authorization_status ?? "")
    ) {
      return { status: "failed", refund: noRefund() };
    }
    try {
      const authorization = await stripe.paymentIntents.retrieve(input.travelAuthorizationIntentId);
      const expectedCapturedCents = (request.travel_authorization_captured_cents ?? 0) + allowanceCents;
      if (authorization.amount_received >= expectedCapturedCents) {
        // A prior attempt already captured this exact separately authorized allowance.
      } else if (
        authorization.status === "requires_capture" &&
        authorization.amount_capturable >= allowanceCents
      ) {
        // Capturing moves money — gated like every other Stripe write
        // (owner decision 2027-01-02); the throw lands in this try's
        // fail-closed path (settlement marked failed, reconciliation).
        assertMoneyMovementEnabled();
        await stripe.paymentIntents.capture(
          input.travelAuthorizationIntentId,
          {
            amount_to_capture: allowanceCents,
            ...(input.preserveTravelAuthorization ? { final_capture: false } : { final_capture: true }),
          },
          { idempotencyKey: `cancellation-allowance:${request.id}:${input.settlementKey}:${allowanceCents}` },
        );
      } else {
        throw new Error("The separate card authorization is not capturable for the approved allowance.");
      }
      await db.update(requestsTable)
        .set({
          travel_authorization_status: input.preserveTravelAuthorization ? "partially_captured" : "captured",
          travel_authorization_captured_cents: sql`${requestsTable.travel_authorization_captured_cents} + ${allowanceCents}`,
          updated_at: new Date(),
        })
        .where(and(
          eq(requestsTable.id, request.id),
          inArray(requestsTable.travel_authorization_status, ["authorized", "partially_captured"]),
        ));
    } catch (err) {
      logger.error({ err, request_id: request.id, settlementKey: input.settlementKey }, "cancellation-settlement: separate allowance capture failed");
      return { status: "failed", refund: noRefund() };
    }
  }

  if ((helperCents > 0 || allowanceCents > 0) && request.helper_id) {
    try {
      if (paymentType === "immediate") {
        const [acct] = await db
          .select({ stripe_account_id: stripeAccountsTable.stripe_account_id, payouts_enabled: stripeAccountsTable.payouts_enabled })
          .from(stripeAccountsTable)
          .where(eq(stripeAccountsTable.user_id, request.helper_id))
          .limit(1);
        if (acct?.payouts_enabled && acct.stripe_account_id) {
          // Loaded on demand (as the completion path does) to keep route imports light.
          const { executeHelperPayout } = await import("./payout-service");
          const pay = async (amountCents: number, key: string) => {
            if (amountCents <= 0) return undefined;
            const payoutData = {
              request_id: request.id,
              helper_id: request.helper_id!,
              requester_id: request.requester_id,
              amount_cents: amountCents,
              platform_fee_cents: 0,
              stripe_account_id: acct.stripe_account_id!,
              request_title: request.title,
              operation_key: input.payoutOperationKey ? `${input.payoutOperationKey}:${key}` : `cancellation-${request.id}-${input.settlementKey}-${key}`,
            };
            try {
              return await executeHelperPayout(payoutData, 1, input.stripeClient);
            } catch (err) {
              await enqueuePayoutRetry(payoutData).catch((queueError) =>
                logger.error({ err: queueError, request_id: request.id }, "cancellation payout retry could not be queued"),
              );
              throw err;
            }
          };
          if (helperCents > 0) {
            const transfer = await pay(helperCents, "helper");
            if (transfer) stripeTransferId = transfer.id;
          }
          if (allowanceCents > 0) {
            const transfer = await pay(allowanceCents, "travel");
            if (transfer) travelStripeTransferId = transfer.id;
          }
        } else {
          payoutPending = true;
        }
      } else if (paymentType === "pay_it_forward") {
        const [helper] = await db
          .select({ community_id: usersTable.community_id })
          .from(usersTable)
          .where(eq(usersTable.id, request.helper_id))
          .limit(1);
        const outcome = await payHelperFromPool({
          entryType: input.payoutOperationKey ? "cancellation_adjustment" : "helper_front",
          requestId: request.id,
          helperId: request.helper_id,
          amount: helperCents / 100,
          requestTitle: `Cancellation settlement: ${request.title}`,
          communityId: helper?.community_id ?? null,
          hubId: request.hub_id ?? null,
        });
        if (outcome === "insufficient" || outcome === "error") payoutPending = true;
      }
    } catch (err) {
      payoutPending = true;
      logger.error({ err, request_id: request.id, settlementKey: input.settlementKey }, "cancellation-settlement: helper payout failed");
    }
  }

  const refund = paymentType === "immediate" && refundCents > 0
    ? await refundImmediatePaymentForRequest(
        request.id,
        input.reason,
        input.stripeClient,
        refundCents < fundedCents ? refundCents : undefined,
        `cancellation:${input.settlementKey}:service-refund`,
      )
    : noRefund();

  const status = refund.failed > 0 ? "failed" : payoutPending ? "payout_pending" : "settled";
  return { status, refund, stripeTransferId, travelStripeTransferId };
}

/**
 * Computes, records (once per request/actor/stage) and executes a cancellation
 * or no-show settlement. Cases that cannot be decided from server evidence are
 * held as "needs_review" for an administrator; no amount is taken from the
 * request body.
 */
export async function settleRequestCancellation(input: SettleCancellationInput): Promise<SettleCancellationOutput> {
  const { request, actor } = input;
  // Money penalties are retired (§11 item 6): fees are permanently disabled,
  // so every new settlement takes the full-refund path and moves no fee,
  // arrival, or travel money. The policy result is computed and recorded
  // for the record only.
  const enabled = false;
  const paymentType = paymentTypeOf(request);
  const grossCents = Math.max(0, Math.round((request.pay_it_forward_amount ?? 0) * 100));

  // Fees off: the requester's full refund must not depend on the ledger.
  let earlyRefund: RequestRefundResult | undefined;
  if (!enabled && actor === "requester") {
    earlyRefund = await refundImmediatePaymentForRequest(request.id, "requester_cancelled", input.stripeClient);
  }

  const run = async (): Promise<SettleCancellationOutput> => {
    const fundedCents = enabled && paymentType === "immediate" && grossCents > 0 ? await fundedCentsFor(request.id) : 0;
    const travelAuthorized =
      request.travel_authorization_status === "authorized" &&
      (!request.travel_authorization_expires_at ||
        request.travel_authorization_expires_at.getTime() > (input.now ?? new Date()).getTime());
    const policy = calculateCancellationSettlement({
      actor,
      paymentType,
      urgency: request.urgency,
      grossCents,
      fundedCents,
      status: request.status,
      hasHelper: request.helper_id != null,
      arrivedAt: request.arrived_at,
      workStartedAt: request.work_started_at,
      noShowNotifiedAt: request.no_show_notified_at,
      policyAccepted: request.cancellation_policy_version === CANCELLATION_POLICY_VERSION,
      travelAuthorized,
      travelAuthorizationMaxCents: request.travel_authorization_max_cents ?? 0,
      arrivalVerified: isArrivalVerified(request),
      now: input.now,
    });
    const settlementKey = `cancel:${request.id}:${actor}:${request.helper_id ?? "none"}:${policy.stage}`;
    const base = { policy, settlementKey, duplicate: false, refund: earlyRefund ?? noRefund() };
    if (!policy.eligible) return { ...base, status: "ineligible" };

    const hasAuthorizedTravel = paymentType === "pay_it_forward" ||
      (request.travel_authorization_required === true && travelAuthorized);
    const preworkTravelReview = enabled && paymentType !== "goodwill" && grossCents > 0 &&
      actor !== "no_show" && request.helper_id != null &&
      (policy.stage === "after_claim_before_arrival" ||
        (policy.stage === "after_arrival_before_work" && actor === "helper")) &&
      hasAuthorizedTravel;
    const needsReview = enabled && paymentType !== "goodwill" && grossCents > 0 &&
      (policy.stage === "after_work_started" || preworkTravelReview);
    const initialStatus = !enabled ? "fees_disabled" : needsReview ? "needs_review" : "processing";

    const [inserted] = await db
      .insert(requestCancellationSettlementsTable)
      .values({
        settlement_key: settlementKey,
        request_id: request.id,
        actor,
        stage: policy.stage,
        payment_type: paymentType,
        gross_cents: grossCents,
        helper_payout_cents: initialStatus === "processing" ? policy.helperPayoutCents : 0,
        requester_refund_cents: initialStatus === "processing" ? policy.requesterRefundCents : 0,
        travel_reimbursement_cents: initialStatus === "processing" ? policy.travelReimbursementCents : 0,
        helper_id: request.helper_id,
        requester_id: request.requester_id,
        reason: input.reason ?? null,
        evidence: {
          arrived_at: request.arrived_at?.toISOString() ?? null,
          work_started_at: request.work_started_at?.toISOString() ?? null,
          no_show_notified_at: request.no_show_notified_at?.toISOString() ?? null,
          arrival_lat: request.arrival_lat ?? null,
          arrival_lng: request.arrival_lng ?? null,
          arrival_verified: isArrivalVerified(request),
          travel_authorization_status: request.travel_authorization_status ?? "not_required",
          travel_authorization_max_cents: request.travel_authorization_max_cents ?? 0,
          prework_travel_review: preworkTravelReview,
          prework_service_refunded: false,
        },
        evidence_due_at: initialStatus === "needs_review" ? new Date((input.now ?? new Date()).getTime() + 48 * 60 * 60 * 1000) : null,
        reminder_due_at: initialStatus === "needs_review" ? new Date((input.now ?? new Date()).getTime() + 24 * 60 * 60 * 1000) : null,
        decision_due_at: initialStatus === "needs_review" ? addCancellationBusinessDays(input.now ?? new Date(), 5) : null,
        status: initialStatus,
      })
      .onConflictDoNothing()
      .returning({ id: requestCancellationSettlementsTable.id });
    if (!inserted) return { ...base, duplicate: true, status: "duplicate" };
    if (preworkTravelReview) {
      const travelRefund = paymentType === "immediate"
        ? await refundImmediatePaymentForRequest(
            request.id,
            `prework-cancellation-service-refund:${settlementKey}`,
            input.stripeClient,
            fundedCents,
            `cancellation:${settlementKey}:service`,
          )
        : noRefund();
      const refundFailed = travelRefund.failed > 0;
      await db.update(requestCancellationSettlementsTable).set({
        requester_refund_cents: Math.round(travelRefund.amount * 100),
        stripe_refund_id: travelRefund.stripeRefundId ?? null,
        status: refundFailed ? "failed" : "needs_review",
        evidence: sql`${requestCancellationSettlementsTable.evidence} || ${JSON.stringify({
          prework_service_refunded: !refundFailed,
        })}::jsonb`,
        updated_at: new Date(),
      }).where(eq(requestCancellationSettlementsTable.id, inserted.id));
      return {
        ...base,
        status: refundFailed ? "failed" : "needs_review",
        refund: travelRefund,
      };
    }
    if (initialStatus !== "processing") return { ...base, status: initialStatus };

    const moved = await moveMoney({
      request,
      settlementKey,
      reason: `${actor}_${policy.stage}`,
      helperCents: paymentType === "immediate"
        ? Math.max(0, policy.helperPayoutCents - policy.travelReimbursementCents)
        : policy.helperPayoutCents,
      refundCents: policy.requesterRefundCents,
      fundedCents,
      allowanceCents: policy.travelReimbursementCents,
      travelAuthorizationIntentId: request.travel_authorization_intent_id,
      payoutOperationKey: `cancellation-${inserted.id}-initial`,
      stripeClient: input.stripeClient,
    });
    await db
      .update(requestCancellationSettlementsTable)
      .set({
        stripe_refund_id: moved.refund.stripeRefundId ?? null,
        stripe_transfer_id: moved.stripeTransferId ?? null,
        travel_stripe_transfer_id: moved.travelStripeTransferId ?? null,
        status: moved.status,
        updated_at: new Date(),
      })
      .where(eq(requestCancellationSettlementsTable.id, inserted.id));
    return { ...base, ...moved };
  };

  try {
    const result = await run();
    if (result.policy.travelReimbursementCents <= 0 && result.status !== "needs_review") {
      await releaseUnusedTravelAuthorization(request, input.stripeClient);
    }
    return result;
  } catch (err) {
    logger.error({ err, request_id: request.id, actor }, "cancellation-settlement: failed — manual follow-up required");
    return {
      policy: { stage: "before_claim", helperPayoutCents: 0, travelReimbursementCents: 0, requesterRefundCents: 0, eligible: false },
      settlementKey: "",
      duplicate: false,
      status: "failed",
      refund: earlyRefund ?? { refunded: 0, failed: 1, amount: 0 },
    };
  }
}

export interface ResolveSettlementInput {
  settlementId: number;
  /** Share of the work completed (0..1), required when work had started. */
  completedShare?: number;
  /** Administrator confirms the helper really arrived. */
  arrivalConfirmed?: boolean;
  /** Administrator-verified travel expense, in cents. */
  verifiedTravelCents?: number;
  note?: string;
  /** True when the decision deadline passed and no administrator verified the work. */
  defaulted?: boolean;
  stripeClient?: Stripe;
}

/** Administrator decision for a held settlement. Claimed atomically, so it runs once.
 * Legacy rows only: new settlements can no longer enter "needs_review". */
export async function resolveHeldSettlement(input: ResolveSettlementInput): Promise<{ ok: boolean; error?: string; status?: string }> {
  const [row] = await db
    .select()
    .from(requestCancellationSettlementsTable)
    .where(eq(requestCancellationSettlementsTable.id, input.settlementId))
    .limit(1);
  if (!row || row.status !== "needs_review") return { ok: false, error: "Settlement is not awaiting review." };
  if (row.stage === "after_work_started" && input.completedShare === undefined) {
    return { ok: false, error: "completed_share is required once work has started." };
  }
  const evidence = row.evidence && typeof row.evidence === "object"
    ? row.evidence as Record<string, unknown>
    : {};
  const preworkTravelReview = evidence["prework_travel_review"] === true;
  if (row.stage === "after_arrival_before_work" && row.actor === "requester" && input.arrivalConfirmed === undefined) {
    return { ok: false, error: "arrival_confirmed is required." };
  }

  const [request] = await db.select().from(requestsTable).where(eq(requestsTable.id, row.request_id)).limit(1);
  if (!request) return { ok: false, error: "Request not found." };

  const [claimed] = await db
    .update(requestCancellationSettlementsTable)
    .set({ status: "processing", updated_at: new Date() })
    .where(and(
      eq(requestCancellationSettlementsTable.id, row.id),
      eq(requestCancellationSettlementsTable.status, "needs_review"),
    ))
    .returning({ id: requestCancellationSettlementsTable.id });
  if (!claimed) return { ok: false, error: "Settlement is already being processed." };

  const paymentType = paymentTypeOf(request);
  const serviceAlreadyRefunded = evidence["prework_service_refunded"] === true;
  const actualFundedCents = paymentType === "immediate" ? await fundedCentsFor(row.request_id) : 0;
  const fundedCents = serviceAlreadyRefunded ? 0 : actualFundedCents;
  const ceiling = paymentType === "immediate" ? fundedCents : row.gross_cents;
  const share = Math.min(1, Math.max(0, input.completedShare ?? 0));
  const serviceEarnedCents = row.stage === "after_work_started"
    ? Math.min(Math.round(row.gross_cents * share), ceiling)
    : 0;
  const claimTravelCents = typeof evidence["helper_travel_claim_cents"] === "number"
    ? Math.max(0, Math.round(evidence["helper_travel_claim_cents"] as number))
    : 0;
  const verifiedTravelCents = preworkTravelReview
    ? Math.min(Math.max(0, Math.round(input.verifiedTravelCents ?? 0)), claimTravelCents)
    : 0;
  const travelPolicy = calculateCancellationSettlement({
    actor: row.actor as CancellationActor,
    paymentType,
    urgency: request.urgency,
    grossCents: row.gross_cents,
    // The service payment may already be refunded; the allowance is funded
    // separately by the authorization or the pre-broadcast pool reserve.
    fundedCents: row.gross_cents,
    status: request.status,
    hasHelper: row.helper_id != null,
    arrivedAt: request.arrived_at,
    workStartedAt: request.work_started_at,
    noShowNotifiedAt: request.no_show_notified_at,
    verifiedExpenseCents: verifiedTravelCents,
    expenseApproved: true,
    policyAccepted: request.cancellation_policy_version === CANCELLATION_POLICY_VERSION,
    travelAuthorized: paymentType !== "immediate" ||
      ["authorized", "partially_captured"].includes(request.travel_authorization_status ?? ""),
    travelAuthorizationMaxCents: Number(evidence["travel_authorization_max_cents"] ?? request.travel_authorization_max_cents ?? 0),
    arrivalVerified: isArrivalVerified(request),
  });
  const travelEarnedCents = preworkTravelReview ? travelPolicy.travelReimbursementCents : 0;
  const requestedDisputeCents = Math.max(0, row.disputed_cents ?? 0);
  const disputedServiceCents = Math.min(requestedDisputeCents, serviceEarnedCents);
  const disputedTravelCents = Math.min(Math.max(0, requestedDisputeCents - disputedServiceCents), travelEarnedCents);
  const disputedCents = disputedServiceCents + disputedTravelCents;
  const helperServiceCents = serviceEarnedCents - disputedServiceCents;
  const helperTravelCents = travelEarnedCents - disputedTravelCents;
  const refundCents = Math.max(0, fundedCents - serviceEarnedCents);
  const helperCents = paymentType === "immediate"
    ? helperServiceCents
    : helperServiceCents + helperTravelCents;
  const allowanceCents = paymentType === "immediate" ? helperTravelCents : 0;

  const moved = await moveMoney({
    request: { ...request, helper_id: row.helper_id },
    settlementKey: row.settlement_key,
    reason: `resolved_${row.stage}`,
    helperCents,
    refundCents,
    fundedCents,
    allowanceCents,
    travelAuthorizationIntentId: request.travel_authorization_intent_id,
    payoutOperationKey: `cancellation-${row.id}-review`,
    preserveTravelAuthorization: disputedTravelCents > 0 && allowanceCents > 0,
    stripeClient: input.stripeClient,
  });
  const finalStatus = moved.status === "settled" && disputedCents > 0 ? "dispute_pending" : moved.status;
  const refundRecorded = serviceAlreadyRefunded
    ? row.requester_refund_cents
    : Math.round(moved.refund.amount * 100);
  await db
    .update(requestCancellationSettlementsTable)
    .set({
      helper_payout_cents: helperServiceCents + helperTravelCents,
      requester_refund_cents: refundRecorded,
      travel_reimbursement_cents: helperTravelCents,
      verified_expense_cents: travelEarnedCents,
      disputed_cents: disputedCents,
      disputed_service_cents: disputedServiceCents,
      disputed_travel_cents: disputedTravelCents,
      completed_share: share,
      stripe_refund_id: moved.refund.stripeRefundId ?? null,
      stripe_transfer_id: moved.stripeTransferId ?? null,
      travel_stripe_transfer_id: moved.travelStripeTransferId ?? null,
      status: finalStatus,
      notes: input.note ?? null,
      evidence: sql`${requestCancellationSettlementsTable.evidence} || ${JSON.stringify({
        decision_defaulted: input.defaulted === true,
      })}::jsonb`,
      dispute_decision_due_at: disputedCents > 0
        ? row.dispute_decision_due_at ?? addCancellationBusinessDays(new Date(), 5)
        : null,
      dispute_deadline_at: disputedCents > 0 || finalStatus !== "settled"
        ? null
        : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      updated_at: new Date(),
    })
    .where(eq(requestCancellationSettlementsTable.id, row.id));
  if (allowanceCents === 0 && disputedTravelCents === 0 && finalStatus === "settled") {
    await releaseUnusedTravelAuthorization(request, input.stripeClient);
  }
  return {
    ok: moved.status !== "failed",
    status: finalStatus,
    ...(moved.status === "failed" ? { error: "The settlement could not be completed; manual reconciliation is required." } : {}),
  };
}

export async function holdCancellationDispute(input: {
  settlementId: number;
  disputedCents: number;
  disputedServiceCents: number;
  disputedTravelCents: number;
  note: string;
  stripeClient?: Stripe;
  now?: Date;
}): Promise<{ ok: boolean; error?: string }> {
  const [row] = await db.select().from(requestCancellationSettlementsTable)
    .where(eq(requestCancellationSettlementsTable.id, input.settlementId)).limit(1);
  if (!row || row.status !== "settled" || row.dispute_submitted_at) {
    return { ok: false, error: "This settlement is not available for a new dispute." };
  }
  const [request] = await db.select().from(requestsTable)
    .where(eq(requestsTable.id, row.request_id)).limit(1);
  if (!request) return { ok: false, error: "Request not found." };
  const serviceCents = Math.max(0, input.disputedServiceCents);
  const travelCents = Math.max(0, input.disputedTravelCents);
  const disputedCents = serviceCents + travelCents;
  if (disputedCents !== input.disputedCents || disputedCents <= 0) {
    return { ok: false, error: "The disputed amount does not match this settlement." };
  }
  const paymentType = paymentTypeOf(request);
  if (paymentType === "immediate" &&
      ((serviceCents > 0 && !row.stripe_transfer_id) ||
       (travelCents > 0 && !row.travel_stripe_transfer_id))) {
    return { ok: false, error: "The disputed amount cannot be held until its helper transfer is recorded." };
  }
  if (paymentType === "pay_it_forward" && row.helper_id == null) {
    return { ok: false, error: "The Pay It Forward helper is missing." };
  }

  const now = input.now ?? new Date();
  const [claimed] = await db.update(requestCancellationSettlementsTable).set({
    status: "processing",
    disputed_cents: disputedCents,
    disputed_service_cents: serviceCents,
    disputed_travel_cents: travelCents,
    dispute_note: input.note,
    dispute_submitted_at: now,
    dispute_decision_due_at: addCancellationBusinessDays(now, 5),
    updated_at: now,
  }).where(and(
    eq(requestCancellationSettlementsTable.id, row.id),
    eq(requestCancellationSettlementsTable.status, "settled"),
    isNull(requestCancellationSettlementsTable.dispute_submitted_at),
  )).returning({ id: requestCancellationSettlementsTable.id });
  if (!claimed) return { ok: false, error: "A dispute was already submitted." };

  try {
    if (paymentType === "immediate") {
      // Transfer reversals are money movement — gated with no exceptions
      // while the switch is off (owner decision 2027-01-02); the throw
      // lands in the fail-closed path below (dispute recorded, holding
      // the amount requires administrator reconciliation).
      assertMoneyMovementEnabled();
      const key = getStripeSecretKey();
      if (!input.stripeClient && !key) throw new Error("Stripe is unavailable for holding the disputed transfer.");
      const stripe = input.stripeClient ?? new Stripe(key!, { apiVersion: "2024-06-20" as Stripe.LatestApiVersion });
      if (serviceCents > 0 && row.stripe_transfer_id) {
        await stripe.transfers.createReversal(row.stripe_transfer_id, { amount: serviceCents }, {
          idempotencyKey: `cancellation-dispute-hold:${row.id}:service:${serviceCents}`,
        });
      }
      if (travelCents > 0 && row.travel_stripe_transfer_id) {
        await stripe.transfers.createReversal(row.travel_stripe_transfer_id, { amount: travelCents }, {
          idempotencyKey: `cancellation-dispute-hold:${row.id}:travel:${travelCents}`,
        });
      }
    } else if (paymentType === "pay_it_forward" && row.helper_id != null) {
      const reversed = await reverseCancellationPoolPayout({
        requestId: request.id,
        helperId: row.helper_id,
        amount: disputedCents / 100,
        requestTitle: request.title,
        hubId: request.hub_id,
        operationKey: `cancellation-dispute-hold:${row.id}`,
      });
      if (reversed !== "paid" && reversed !== "duplicate") {
        throw new Error(`The Pay It Forward dispute hold could not be recorded (${reversed}).`);
      }
    }
  } catch (err) {
    logger.error({ err, request_id: request.id, settlement_id: row.id }, "cancellation dispute hold failed");
    await db.update(requestCancellationSettlementsTable).set({
      status: "failed",
      notes: "Dispute recorded, but holding the paid amount requires administrator reconciliation.",
      updated_at: new Date(),
    }).where(eq(requestCancellationSettlementsTable.id, row.id));
    return { ok: false, error: "The dispute was recorded, but the paid amount could not be held automatically. Administrator reconciliation is required." };
  }

  await db.update(requestCancellationSettlementsTable).set({
    status: "disputed",
    helper_payout_cents: Math.max(0, row.helper_payout_cents - disputedCents),
    travel_reimbursement_cents: Math.max(0, row.travel_reimbursement_cents - travelCents),
    dispute_reversed_from_helper: true,
    updated_at: new Date(),
  }).where(and(
    eq(requestCancellationSettlementsTable.id, row.id),
    eq(requestCancellationSettlementsTable.status, "processing"),
  ));
  return { ok: true };
}

export async function resolveCancellationDispute(input: {
  settlementId: number;
  awardTo: "helper" | "requester";
  note?: string;
  stripeClient?: Stripe;
}): Promise<{ ok: boolean; error?: string; status?: string }> {
  // Legacy rows only: new settlements can no longer enter a disputed state.
  const [row] = await db.select().from(requestCancellationSettlementsTable)
    .where(eq(requestCancellationSettlementsTable.id, input.settlementId)).limit(1);
  const allowedStatuses = ["dispute_pending", "disputed", "appeal_pending"];
  if (!row || !allowedStatuses.includes(row.status) || row.disputed_cents <= 0) {
    return { ok: false, error: "No disputed amount is awaiting a decision." };
  }
  const [request] = await db.select().from(requestsTable)
    .where(eq(requestsTable.id, row.request_id)).limit(1);
  if (!request) return { ok: false, error: "Request not found." };

  const priorStatus = row.status;
  const priorAward = row.dispute_awarded_to ?? (priorStatus === "disputed" && !row.dispute_reversed_from_helper ? "helper" : null);
  const wasHeld = priorStatus === "dispute_pending" ||
    (priorStatus === "disputed" && row.dispute_reversed_from_helper === true) ||
    (priorStatus === "appeal_pending" && priorAward === "requester");
  const amount = row.disputed_cents;
  const serviceCents = Math.max(0, row.disputed_service_cents ?? amount);
  const travelCents = Math.max(0, row.disputed_travel_cents ?? 0);
  const paymentType = paymentTypeOf(request);
  const isAppealDecision = priorStatus === "appeal_pending";
  const decisionOperation = isAppealDecision ? "appeal" : "decision";
  const [claimed] = await db.update(requestCancellationSettlementsTable)
    .set({ status: "processing", updated_at: new Date() })
    .where(and(
      eq(requestCancellationSettlementsTable.id, row.id),
      inArray(requestCancellationSettlementsTable.status, allowedStatuses),
    )).returning({ id: requestCancellationSettlementsTable.id });
  if (!claimed) return { ok: false, error: "The disputed amount is already being processed." };

  let moved: Awaited<ReturnType<typeof moveMoney>> = { status: "settled", refund: noRefund() };
  let reversalCompleted = false;
  try {
    if (input.awardTo === "helper" && (wasHeld || priorAward === "requester")) {
      const alreadyCapturedTravel = row.dispute_reversed_from_helper === true;
      moved = await moveMoney({
        request: { ...request, helper_id: row.helper_id },
        settlementKey: `${row.settlement_key}:${decisionOperation}`,
        reason: "disputed_amount_awarded_to_helper",
        helperCents: paymentType === "immediate" && !alreadyCapturedTravel
          ? serviceCents
          : serviceCents + travelCents,
        refundCents: 0,
        fundedCents: amount,
        allowanceCents: paymentType === "immediate" && !alreadyCapturedTravel ? travelCents : 0,
        travelAuthorizationIntentId: request.travel_authorization_intent_id,
        payoutOperationKey: `cancellation-${row.id}-${decisionOperation}-helper`,
        stripeClient: input.stripeClient,
      });
    } else if (input.awardTo === "requester" && priorAward === "helper" && !wasHeld) {
      if (paymentType === "immediate") {
        const key = getStripeSecretKey();
        if (!input.stripeClient && !key) throw new Error("Stripe is unavailable for the disputed transfer reversal.");
        const stripe = input.stripeClient ?? new Stripe(key!, { apiVersion: "2024-06-20" as Stripe.LatestApiVersion });
        // Reversals gated (owner decision 2027-01-02) — fail-closed catch below.
        assertMoneyMovementEnabled();
        if (serviceCents > 0) {
          if (!row.stripe_transfer_id) throw new Error("The helper service transfer is missing.");
          await stripe.transfers.createReversal(row.stripe_transfer_id, { amount: serviceCents }, {
            idempotencyKey: `cancellation-dispute-reversal:${row.id}:${decisionOperation}:service:${serviceCents}`,
          });
        }
        if (travelCents > 0) {
          if (!row.travel_stripe_transfer_id) throw new Error("The helper travel transfer is missing.");
          await stripe.transfers.createReversal(row.travel_stripe_transfer_id, { amount: travelCents }, {
            idempotencyKey: `cancellation-dispute-reversal:${row.id}:${decisionOperation}:travel:${travelCents}`,
          });
        }
        reversalCompleted = true;
      } else if (paymentType === "pay_it_forward" && row.helper_id != null) {
        const reversed = await reverseCancellationPoolPayout({
          requestId: request.id,
          helperId: row.helper_id,
          amount: amount / 100,
          requestTitle: request.title,
          hubId: request.hub_id,
          operationKey: `cancellation-dispute-reversal:${row.id}:${decisionOperation}`,
        });
        if (reversed !== "paid" && reversed !== "duplicate") throw new Error(`The pool reversal failed (${reversed}).`);
        reversalCompleted = true;
      }
    }
  } catch (err) {
    logger.error({ err, request_id: request.id, settlement_id: row.id }, "cancellation dispute decision failed");
    await db.update(requestCancellationSettlementsTable).set({ status: "failed", updated_at: new Date() })
      .where(eq(requestCancellationSettlementsTable.id, row.id));
    return { ok: false, status: "failed", error: "The disputed amount could not be moved; administrator reconciliation is required." };
  }
  if (moved.status === "failed") {
    await db.update(requestCancellationSettlementsTable).set({ status: "failed", updated_at: new Date() })
      .where(eq(requestCancellationSettlementsTable.id, row.id));
    return { ok: false, status: "failed", error: "The disputed amount could not be moved; administrator reconciliation is required." };
  }

  const helperPayoutDelta = moved.status === "settled" && input.awardTo === "helper" && (wasHeld || priorAward === "requester")
    ? amount
    : moved.status === "settled" && input.awardTo === "requester" && priorAward === "helper" && !wasHeld
      ? -amount
      : 0;
  const travelPayoutDelta = moved.status === "settled" && input.awardTo === "helper" && (wasHeld || priorAward === "requester")
    ? travelCents
    : moved.status === "settled" && input.awardTo === "requester" && priorAward === "helper" && !wasHeld
      ? -travelCents
      : 0;
  const finalDecision = isAppealDecision;
  const decisionAt = new Date();
  await db.update(requestCancellationSettlementsTable).set({
    status: moved.status,
    helper_payout_cents: Math.max(0, row.helper_payout_cents + helperPayoutDelta),
    travel_reimbursement_cents: Math.max(0, row.travel_reimbursement_cents + travelPayoutDelta),
    stripe_refund_id: moved.refund.stripeRefundId ?? row.stripe_refund_id,
    stripe_transfer_id: moved.stripeTransferId ?? row.stripe_transfer_id,
    travel_stripe_transfer_id: moved.travelStripeTransferId ?? row.travel_stripe_transfer_id,
    dispute_awarded_to: input.awardTo,
    dispute_reversed_from_helper: input.awardTo === "requester"
      ? row.dispute_reversed_from_helper === true || reversalCompleted
      : false,
    dispute_deadline_at: finalDecision
      ? row.dispute_deadline_at
      : new Date(decisionAt.getTime() + 7 * 24 * 60 * 60 * 1000),
    dispute_finalized_at: finalDecision && input.awardTo === "helper" && moved.status === "settled" ? decisionAt : null,
    appeal_decided_at: finalDecision ? decisionAt : row.appeal_decided_at,
    notes: input.note ?? `Disputed amount awarded to ${input.awardTo}.`,
    updated_at: decisionAt,
  }).where(eq(requestCancellationSettlementsTable.id, row.id));

  if (finalDecision && input.awardTo === "requester") {
    const finalized = await finalizeCancellationDisputeAward({
      settlementId: row.id,
      stripeClient: input.stripeClient,
      force: true,
    });
    if (!finalized.ok) return { ok: false, status: "failed", error: finalized.error };
  }
  return { ok: moved.status === "settled", status: moved.status, ...(moved.status === "settled" ? {} : { error: "The disputed payout remains pending reconciliation." }) };
}

export async function finalizeCancellationDisputeAward(input: {
  settlementId: number;
  stripeClient?: Stripe;
  now?: Date;
  force?: boolean;
}): Promise<{ ok: boolean; error?: string }> {
  const [row] = await db.select().from(requestCancellationSettlementsTable)
    .where(eq(requestCancellationSettlementsTable.id, input.settlementId)).limit(1);
  if (!row || row.status !== "settled" || row.dispute_awarded_to !== "requester" || row.dispute_finalized_at) {
    return { ok: false, error: "This requester-awarded dispute is not ready for finalization." };
  }
  if (row.appeal_submitted_at && !row.appeal_decided_at) {
    return { ok: false, error: "The appeal must be decided before the dispute can be finalized." };
  }
  const now = input.now ?? new Date();
  if (!input.force && (!row.dispute_deadline_at || row.dispute_deadline_at.getTime() > now.getTime())) {
    return { ok: false, error: "The appeal window is still open." };
  }
  const [request] = await db.select().from(requestsTable).where(eq(requestsTable.id, row.request_id)).limit(1);
  if (!request) return { ok: false, error: "Request not found." };
  const [claimed] = await db.update(requestCancellationSettlementsTable).set({
    status: "processing",
    updated_at: now,
  }).where(and(
    eq(requestCancellationSettlementsTable.id, row.id),
    eq(requestCancellationSettlementsTable.status, "settled"),
    isNull(requestCancellationSettlementsTable.dispute_finalized_at),
  )).returning({ id: requestCancellationSettlementsTable.id });
  if (!claimed) return { ok: false, error: "The dispute is already being finalized." };

  const paymentType = paymentTypeOf(request);
  let serviceRefund = noRefund();
  let travelRefundId: string | undefined;
  let travelRefundCents = 0;
  try {
    if (paymentType === "immediate") {
      const serviceCents = Math.max(0, row.disputed_service_cents ?? 0);
      if (serviceCents > 0) {
        serviceRefund = await refundImmediatePaymentForRequest(
          request.id,
          `cancellation_dispute_finalized:${row.id}`,
          input.stripeClient,
          serviceCents,
          `cancellation-dispute:${row.id}:service`,
        );
        if (serviceRefund.failed > 0) throw new Error("The disputed service refund failed.");
      }
      const travelCents = Math.max(0, row.disputed_travel_cents ?? 0);
      if (travelCents > 0 && row.dispute_reversed_from_helper) {
        const stripeKey = getStripeSecretKey();
        if (!input.stripeClient && !stripeKey) throw new Error("Stripe is unavailable for the separate travel refund.");
        if (!request.travel_authorization_intent_id) throw new Error("The separate travel payment is missing.");
        const stripe = input.stripeClient ?? new Stripe(stripeKey!, { apiVersion: "2024-06-20" as Stripe.LatestApiVersion });
        // Refunds gated (owner decision 2027-01-02) — fail-closed catch below.
        assertMoneyMovementEnabled();
        const refund = await stripe.refunds.create({
          payment_intent: request.travel_authorization_intent_id,
          amount: travelCents,
          metadata: { request_id: String(request.id), cancellation_settlement_id: String(row.id), refund_reason: "disputed_travel_awarded_to_requester" },
        }, { idempotencyKey: `cancellation-dispute:${row.id}:travel:${travelCents}` });
        travelRefundId = refund.id;
        travelRefundCents = travelCents;
      }
    }
    if (paymentType === "immediate" && !row.dispute_reversed_from_helper) {
      await releaseUnusedTravelAuthorization(request, input.stripeClient);
    }
  } catch (err) {
    logger.error({ err, request_id: request.id, settlement_id: row.id }, "cancellation dispute refund finalization failed");
    await db.update(requestCancellationSettlementsTable).set({ status: "failed", updated_at: new Date() })
      .where(eq(requestCancellationSettlementsTable.id, row.id));
    return { ok: false, error: "The requester refund could not be finalized; administrator reconciliation is required." };
  }

  await db.update(requestCancellationSettlementsTable).set({
    status: "settled",
    requester_refund_cents: row.requester_refund_cents + Math.round(serviceRefund.amount * 100) + travelRefundCents,
    stripe_refund_id: serviceRefund.stripeRefundId ?? row.stripe_refund_id,
    travel_stripe_refund_id: travelRefundId ?? row.travel_stripe_refund_id,
    dispute_finalized_at: now,
    updated_at: now,
  }).where(eq(requestCancellationSettlementsTable.id, row.id));
  return { ok: true };
}
