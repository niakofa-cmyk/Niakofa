import type Stripe from "stripe";
import {
  db,
  paymentTransactionsTable,
  requestCancellationSettlementsTable,
  requestsTable,
  stripeAccountsTable,
  usersTable,
} from "@workspace/db";
import { and, eq } from "drizzle-orm";
import {
  ARRIVAL_FEE_CAP_CENTS,
  ARRIVAL_FEE_RATE,
  calculateCancellationSettlement,
  isArrivalVerified,
  type CancellationActor,
  type CancellationPolicyResult,
} from "./cancellation-policy";
import { resolveRequestPaymentType } from "./request-payment-type";
import { refundImmediatePaymentForRequest, type RequestRefundResult } from "./request-refund";
import { payHelperFromPool } from "./community-pool";
import { logger } from "./logger";

/**
 * Partial refunds and cancellation fees apply only once the terms wording has
 * been reviewed and published. Until the operator sets this, a requester
 * cancellation refunds in full and the computed schedule is only recorded.
 */
export function cancellationFeesEnabled(): boolean {
  return process.env["CANCELLATION_FEES_ENABLED"] === "true";
}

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
}

const noRefund = (): RequestRefundResult => ({ refunded: 0, failed: 0, amount: 0 });
const paymentTypeOf = (request: SettlementRequest) =>
  resolveRequestPaymentType(request.payment_type as "immediate" | "pay_it_forward" | "goodwill" | null);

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
  stripeClient?: Stripe;
}): Promise<{ status: "settled" | "payout_pending" | "failed"; refund: RequestRefundResult; stripeTransferId?: string }> {
  const { request, helperCents, refundCents, fundedCents } = input;
  const paymentType = paymentTypeOf(request);
  let stripeTransferId: string | undefined;
  let payoutPending = false;

  if (helperCents > 0 && request.helper_id) {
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
          const transfer = await executeHelperPayout({
            request_id: request.id,
            helper_id: request.helper_id,
            requester_id: request.requester_id,
            amount_cents: helperCents,
            platform_fee_cents: 0,
            stripe_account_id: acct.stripe_account_id,
            request_title: request.title,
          }, 1, input.stripeClient);
          stripeTransferId = transfer.id;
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
          entryType: "helper_front",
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
      )
    : noRefund();

  const status = refund.failed > 0 ? "failed" : payoutPending ? "payout_pending" : "settled";
  return { status, refund, stripeTransferId };
}

/**
 * Computes, records (once per request/actor/stage) and executes a cancellation
 * or no-show settlement. Cases that cannot be decided from server evidence are
 * held as "needs_review" for an administrator; no amount is taken from the
 * request body.
 */
export async function settleRequestCancellation(input: SettleCancellationInput): Promise<SettleCancellationOutput> {
  const { request, actor } = input;
  const enabled = cancellationFeesEnabled();
  const paymentType = paymentTypeOf(request);
  const grossCents = Math.max(0, Math.round((request.pay_it_forward_amount ?? 0) * 100));

  // Fees off: the requester's full refund must not depend on the ledger.
  let earlyRefund: RequestRefundResult | undefined;
  if (!enabled && actor === "requester") {
    earlyRefund = await refundImmediatePaymentForRequest(request.id, "requester_cancelled", input.stripeClient);
  }

  const run = async (): Promise<SettleCancellationOutput> => {
    const fundedCents = enabled && paymentType === "immediate" && grossCents > 0 ? await fundedCentsFor(request.id) : 0;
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
      now: input.now,
    });
    const settlementKey = `cancel:${request.id}:${actor}:${request.helper_id ?? "none"}:${policy.stage}`;
    const base = { policy, settlementKey, duplicate: false, refund: earlyRefund ?? noRefund() };
    if (!policy.eligible) return { ...base, status: "ineligible" };

    const arrivalFee = policy.stage === "no_show" || (actor === "requester" && policy.stage === "after_arrival_before_work");
    const needsReview = enabled && paymentType !== "goodwill" && grossCents > 0 &&
      (policy.stage === "after_work_started" || (arrivalFee && !isArrivalVerified(request)));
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
        },
        status: initialStatus,
      })
      .onConflictDoNothing()
      .returning({ id: requestCancellationSettlementsTable.id });
    if (!inserted) return { ...base, duplicate: true, status: "duplicate" };
    if (initialStatus !== "processing") return { ...base, status: initialStatus };

    const moved = await moveMoney({
      request,
      settlementKey,
      reason: `${actor}_${policy.stage}`,
      helperCents: policy.helperPayoutCents,
      refundCents: policy.requesterRefundCents,
      fundedCents,
      stripeClient: input.stripeClient,
    });
    await db
      .update(requestCancellationSettlementsTable)
      .set({
        stripe_refund_id: moved.refund.stripeRefundId ?? null,
        stripe_transfer_id: moved.stripeTransferId ?? null,
        status: moved.status,
        updated_at: new Date(),
      })
      .where(eq(requestCancellationSettlementsTable.id, inserted.id));
    return { ...base, ...moved };
  };

  try {
    return await run();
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
  note?: string;
  stripeClient?: Stripe;
}

/** Administrator decision for a held settlement. Claimed atomically, so it runs once. */
export async function resolveHeldSettlement(input: ResolveSettlementInput): Promise<{ ok: boolean; error?: string; status?: string }> {
  if (!cancellationFeesEnabled()) return { ok: false, error: "Cancellation fees are not enabled." };
  const [row] = await db
    .select()
    .from(requestCancellationSettlementsTable)
    .where(eq(requestCancellationSettlementsTable.id, input.settlementId))
    .limit(1);
  if (!row || row.status !== "needs_review") return { ok: false, error: "Settlement is not awaiting review." };
  if (row.stage === "after_work_started" && input.completedShare === undefined) {
    return { ok: false, error: "completed_share is required once work has started." };
  }
  if (row.stage !== "after_work_started" && input.arrivalConfirmed === undefined) {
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

  const fundedCents = row.payment_type === "immediate" ? await fundedCentsFor(row.request_id) : 0;
  const ceiling = row.payment_type === "immediate" ? fundedCents : row.gross_cents;
  const share = Math.min(1, Math.max(0, input.completedShare ?? 0));
  const earned = row.stage === "after_work_started"
    ? Math.round(row.gross_cents * share)
    : input.arrivalConfirmed
      ? Math.min(Math.round(row.gross_cents * ARRIVAL_FEE_RATE), ARRIVAL_FEE_CAP_CENTS)
      : 0;
  const helperCents = Math.min(earned, ceiling);
  const refundCents = Math.max(0, fundedCents - helperCents);

  const moved = await moveMoney({
    request: { ...request, helper_id: row.helper_id },
    settlementKey: row.settlement_key,
    reason: `resolved_${row.stage}`,
    helperCents,
    refundCents,
    fundedCents,
    stripeClient: input.stripeClient,
  });
  await db
    .update(requestCancellationSettlementsTable)
    .set({
      helper_payout_cents: helperCents,
      requester_refund_cents: refundCents,
      completed_share: share,
      stripe_refund_id: moved.refund.stripeRefundId ?? null,
      stripe_transfer_id: moved.stripeTransferId ?? null,
      status: moved.status,
      notes: input.note ?? null,
      updated_at: new Date(),
    })
    .where(eq(requestCancellationSettlementsTable.id, row.id));
  return { ok: true, status: moved.status };
}
