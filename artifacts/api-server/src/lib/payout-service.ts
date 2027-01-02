import Stripe from "stripe";
import {
  db,
  governmentRequestFundingTable,
  paymentTransactionsTable,
  payoutOperationsTable,
  requestCancellationSettlementsTable,
  transactionsTable,
} from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import type { PayoutJobData } from "./queue";
import { broadcast } from "./ws-hub";
import { getStripeSecretKey } from "./stripe-config";
import { isStripeTransferCapabilityError } from "./stripe-errors";
import { recordGovernmentFundingTransfer } from "./government-funding-reconciliation";
import { assertMoneyMovementEnabled, isMoneyMovementEnabled } from "./launch-flags";

export async function executeHelperPayout(
  data: PayoutJobData,
  attempt: number,
  stripeClient?: Stripe,
): Promise<Stripe.Transfer> {
  const {
    request_id, helper_id, requester_id,
    amount_cents, platform_fee_cents, stripe_account_id,
    request_title: _request_title, operation_key: requestedOperationKey,
  } = data;
  if (platform_fee_cents !== 0) {
    throw new Error("Helper payouts must transfer 100% of accepted compensation; nonzero platform deductions are disabled.");
  }
  const stripeKey = getStripeSecretKey();
  if (!stripeClient && !stripeKey) throw new Error("STRIPE_SECRET_KEY not configured");

  const stripe = stripeClient ?? new Stripe(stripeKey!);
  const operationKey = requestedOperationKey ?? `payout-${request_id}-${helper_id}`;

  const operation = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(payoutOperationsTable)
      .values({
        operation_key: operationKey,
        request_id,
        helper_id,
        requester_id,
        amount_cents,
        platform_fee_cents,
        stripe_account_id,
        state: "claimed",
        last_attempt: attempt,
        notes: "Payout operation claimed; awaiting Stripe reconciliation.",
      })
      .onConflictDoNothing()
      .returning({
        id: payoutOperationsTable.id,
        state: payoutOperationsTable.state,
        request_id: payoutOperationsTable.request_id,
        helper_id: payoutOperationsTable.helper_id,
        requester_id: payoutOperationsTable.requester_id,
        amount_cents: payoutOperationsTable.amount_cents,
        platform_fee_cents: payoutOperationsTable.platform_fee_cents,
        stripe_account_id: payoutOperationsTable.stripe_account_id,
        stripe_transfer_id: payoutOperationsTable.stripe_transfer_id,
      });
    if (created) return created;

    const [existing] = await tx
      .select({
        id: payoutOperationsTable.id,
        state: payoutOperationsTable.state,
        request_id: payoutOperationsTable.request_id,
        helper_id: payoutOperationsTable.helper_id,
        requester_id: payoutOperationsTable.requester_id,
        amount_cents: payoutOperationsTable.amount_cents,
        platform_fee_cents: payoutOperationsTable.platform_fee_cents,
        stripe_account_id: payoutOperationsTable.stripe_account_id,
        stripe_transfer_id: payoutOperationsTable.stripe_transfer_id,
      })
      .from(payoutOperationsTable)
      .where(eq(payoutOperationsTable.operation_key, operationKey))
      .limit(1);
    if (
      !existing ||
      existing.request_id !== request_id ||
      existing.helper_id !== helper_id ||
      existing.requester_id !== requester_id ||
      existing.amount_cents !== amount_cents ||
      existing.platform_fee_cents !== platform_fee_cents ||
      existing.stripe_account_id !== stripe_account_id
    ) {
      throw new Error("payout operation identity conflict requires reconciliation");
    }
    return existing;
  });

  // §11 item 2.65 second ring — service-layer money gate. This service is
  // the single choke point that creates Stripe transfers, and it is
  // reachable from callers no route gate covers (the requester-confirm
  // and auto-release release helpers, held-payout release, cancellation
  // settlement). While money movement is off it refuses BEFORE any
  // Stripe list/create or funding read, so no caller can move money.
  // One exemption, mirroring the webhook rule: an operation that already
  // completed with a transfer id is reconciliation of money that already
  // moved — recording it stays open so the ledger can catch up.
  if (
    !isMoneyMovementEnabled() &&
    !(operation.state === "completed" && operation.stripe_transfer_id)
  ) {
    assertMoneyMovementEnabled();
  }

  const transferGroup = `niakofa-request-${operation.request_id}`;
  const operationPayoutCents = operation.amount_cents;
  // Build exclusively from the durable operation, rather than retry job
  // fields. Stripe associates an idempotency key with the complete request
  // payload; this keeps the key's parameters byte-for-byte logical equals
  // even if a retried job has stale or changed display data.
  const transferParams: Stripe.TransferCreateParams = {
    amount: operationPayoutCents,
    currency: "usd",
    destination: operation.stripe_account_id,
    transfer_group: transferGroup,
    description: "Niakofa — Pay It Forward payout",
    metadata: {
      request_id: String(operation.request_id),
      helper_id: String(operation.helper_id),
      operation_key: operationKey,
      platform_fee_cents: String(operation.platform_fee_cents),
    },
  };

  let transfer: Stripe.Transfer;
  if (operation.state === "completed" && operation.stripe_transfer_id) {
    transfer = await stripe.transfers.retrieve(operation.stripe_transfer_id);
  } else {
    const candidates = await stripe.transfers.list({
      transfer_group: transferGroup,
      limit: 100,
    });
    const exactMatches = candidates.data.filter((candidate) =>
      candidate.destination === operation.stripe_account_id &&
      candidate.amount === operationPayoutCents &&
      candidate.currency === "usd" &&
      candidate.metadata.request_id === String(operation.request_id) &&
      candidate.metadata.helper_id === String(operation.helper_id) &&
      candidate.metadata.operation_key === operationKey &&
      candidate.metadata.platform_fee_cents === String(operation.platform_fee_cents));
    if (exactMatches.length > 1) {
      throw new Error("multiple exact Stripe transfers require payout reconciliation");
    }

    // Pay Now funding gate: a Pay Now request is broadcast to helpers before
    // the requester confirms Stripe checkout, so completion alone does not
    // prove the platform was ever paid. Never create a transfer out of the
    // platform balance unless confirmed funding covers the gross amount —
    // either the requester's completed immediate payment (marked completed
    // only by the signed payment_intent.succeeded webhook) or approved
    // government funding allocations for this request. An already-created
    // transfer (exactMatches) is exempt so reconciliation can still record
    // it. Throwing here lets the completion path enqueue its payout retry,
    // which succeeds once a delayed webhook lands.
    if (!exactMatches[0]) {
      const [paidRows, fundingRows] = await Promise.all([
        db
          .select({ amount: paymentTransactionsTable.amount })
          .from(paymentTransactionsTable)
          .where(and(
            eq(paymentTransactionsTable.request_id, operation.request_id),
            eq(paymentTransactionsTable.requester_id, operation.requester_id),
            eq(paymentTransactionsTable.payment_type, "immediate"),
            eq(paymentTransactionsTable.state, "completed"),
          )),
        db
          .select({ amount: governmentRequestFundingTable.amount })
          .from(governmentRequestFundingTable)
          .where(and(
            eq(governmentRequestFundingTable.request_id, operation.request_id),
            eq(governmentRequestFundingTable.status, "approved"),
          )),
      ]);
      const fundedCents =
        paidRows.reduce((sum, row) => sum + Math.round(row.amount * 100), 0) +
        fundingRows.reduce((sum, row) => sum + Math.round(Number(row.amount) * 100), 0);
      if (fundedCents < operation.amount_cents) {
        throw Object.assign(
          new Error(
            `requester payment not confirmed for request ${operation.request_id}: ` +
            `funded ${fundedCents} of ${operation.amount_cents} cents — payout held`,
          ),
          { code: "payment_not_confirmed" },
        );
      }
    }

    try {
      transfer = exactMatches[0] ?? await stripe.transfers.create(transferParams, {
        idempotencyKey: operationKey,
      });
    } catch (error) {
      if (isStripeTransferCapabilityError(error)) {
        await db
          .update(payoutOperationsTable)
          .set({
            state: "failed",
            last_attempt: attempt,
            notes:
              "Stripe rejected the destination: Accounts v2 recipient capability " +
              "stripe_balance.stripe_transfers is not active. Re-onboard the payout account.",
            updated_at: new Date(),
          })
          .where(eq(payoutOperationsTable.id, operation.id));
      }
      throw error;
    }
  }

  await db.transaction(async (tx) => {
    const [completed] = await tx
      .update(payoutOperationsTable)
      .set({
        state: "completed",
        stripe_transfer_id: transfer.id,
        last_attempt: attempt,
        notes: `Payout reconciled (attempt ${attempt}). Helper received 100% of accepted compensation.`,
        updated_at: new Date(),
      })
      .where(and(
        eq(payoutOperationsTable.id, operation.id),
        eq(payoutOperationsTable.operation_key, operationKey),
      ))
      .returning({ id: payoutOperationsTable.id });
    if (!completed) {
      throw new Error("payout operation disappeared during reconciliation");
    }

    await tx
      .insert(transactionsTable)
      .values({
        user_id: operation.helper_id,
        request_id: operation.request_id,
        type: "payout_sent",
        amount: operationPayoutCents / 100,
        description: "Niakofa — Pay It Forward payout",
        idempotency_key: operationKey,
      })
      .onConflictDoNothing();
  });

  await recordGovernmentFundingTransfer(transfer);

  const cancellationMatch = operationKey.match(/^cancellation-(\d+)-/);
  if (cancellationMatch) {
    const settlementId = Number(cancellationMatch[1]);
    const isTravelTransfer = operationKey.endsWith(":travel");
    await db.update(requestCancellationSettlementsTable)
      .set(isTravelTransfer
        ? { travel_stripe_transfer_id: transfer.id, updated_at: new Date() }
        : { stripe_transfer_id: transfer.id, updated_at: new Date() })
      .where(eq(requestCancellationSettlementsTable.id, settlementId));
    const [settlement] = await db.select().from(requestCancellationSettlementsTable)
      .where(eq(requestCancellationSettlementsTable.id, settlementId)).limit(1);
    if (settlement?.status === "payout_pending") {
      const operations = await db.select({ state: payoutOperationsTable.state })
        .from(payoutOperationsTable)
        .where(and(
          eq(payoutOperationsTable.request_id, settlement.request_id),
          sql`${payoutOperationsTable.operation_key} LIKE ${`cancellation-${settlementId}-%`}`,
        ));
      if (operations.length > 0 && operations.every((item) => item.state === "completed")) {
        const helperDecisionPending = settlement.dispute_awarded_to === "helper" && settlement.disputed_cents > 0;
        await db.update(requestCancellationSettlementsTable).set({
          status: settlement.dispute_submitted_at && !settlement.dispute_awarded_to
            ? "dispute_pending"
            : "settled",
          ...(helperDecisionPending ? {
            helper_payout_cents: settlement.helper_payout_cents + settlement.disputed_cents,
            travel_reimbursement_cents: settlement.travel_reimbursement_cents + settlement.disputed_travel_cents,
            dispute_reversed_from_helper: false,
            dispute_finalized_at: settlement.appeal_submitted_at ? new Date() : settlement.dispute_finalized_at,
          } : {}),
          // A reviewed decision whose payout finished late still gets its
          // full 7-calendar-day dispute window.
          ...(settlement.decision_due_at && !settlement.dispute_deadline_at && !settlement.dispute_submitted_at
            ? { dispute_deadline_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000) }
            : {}),
          updated_at: new Date(),
        }).where(and(
          eq(requestCancellationSettlementsTable.id, settlementId),
          eq(requestCancellationSettlementsTable.status, "payout_pending"),
        ));
      }
    }
  }

  broadcast({
    type: "payout_sent",
    payload: {
      request_id: operation.request_id,
      helper_id: operation.helper_id,
      amount: operationPayoutCents / 100,
      transfer_id: transfer.id,
      retried: attempt > 1,
    },
  });
  return transfer;
}