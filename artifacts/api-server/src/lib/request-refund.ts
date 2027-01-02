import Stripe from "stripe";
import { db, paymentTransactionsTable } from "@workspace/db";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { getStripeSecretKey } from "./stripe-config";
import { logger } from "./logger";
import { isMoneyMovementEnabled } from "./launch-flags";

/**
 * Refund a requester's confirmed Pay Now (immediate) payment — in full or
 * partially (when a cancellation/no-show settlement pays the helper part of
 * the accepted amount).
 */
export interface RequestRefundResult {
  refunded: number;
  failed: number;
  /** Total dollars covered by successful refunds. */
  amount: number;
  /** First Stripe refund ID created or returned under the idempotency key. */
  stripeRefundId?: string;
}

export async function refundImmediatePaymentForRequest(
  requestId: number,
  reason: string,
  stripeClient?: Stripe,
  /** Optional cap in cents for partial refunds; omit for a full refund. */
  maxRefundCents?: number,
  /** Distinguishes separate, legitimate partial refunds for the same request. */
  idempotencyScope?: string,
): Promise<RequestRefundResult> {
  const result: RequestRefundResult = { refunded: 0, failed: 0, amount: 0 };
  if (maxRefundCents !== undefined && maxRefundCents <= 0) return result;

  let rows;
  try {
    rows = await db
      .select({
        id: paymentTransactionsTable.id,
        amount: paymentTransactionsTable.amount,
        amount_refunded: paymentTransactionsTable.amount_refunded,
        stripe_payment_intent_id: paymentTransactionsTable.stripe_payment_intent_id,
      })
      .from(paymentTransactionsTable)
      .where(
        and(
          eq(paymentTransactionsTable.request_id, requestId),
          eq(paymentTransactionsTable.payment_type, "immediate"),
          eq(paymentTransactionsTable.state, "completed"),
          isNotNull(paymentTransactionsTable.stripe_payment_intent_id),
          isNull(paymentTransactionsTable.stripe_transfer_id),
        ),
      );
  } catch (err) {
    logger.error({ err, request_id: requestId, reason }, "request-refund: payment lookup failed");
    result.failed++;
    return result;
  }

  const eligible = rows.filter(
    (r) => r.stripe_payment_intent_id && (r.amount_refunded ?? 0) < r.amount,
  );
  if (eligible.length === 0) return result;

  // Money-gate coverage closure (owner decision 2027-01-02): refunds are
  // money movement — while FEATURE_MONEY_MOVEMENT is off, no Stripe
  // refund is issued, not even for a legacy row. The refund reports as
  // failed so every caller keeps its existing fail-closed path
  // (settlement marked failed / administrator reconciliation); a legacy
  // case that genuinely needs a refund while the switch is off requires
  // the owner's explicit call, never a silent exception.
  if (!isMoneyMovementEnabled()) {
    logger.error(
      { request_id: requestId, reason, payments: eligible.length },
      "request-refund: money movement is off — refund NOT issued, manual follow-up required",
    );
    result.failed += eligible.length;
    return result;
  }

  const stripeKey = getStripeSecretKey();
  if (!stripeClient && !stripeKey) {
    logger.error(
      { request_id: requestId, reason, payments: eligible.length },
      "request-refund: STRIPE_SECRET_KEY not configured — refund NOT issued, manual follow-up required",
    );
    result.failed += eligible.length;
    return result;
  }
  const stripe = stripeClient ?? new Stripe(stripeKey!, { apiVersion: "2024-06-20" as Stripe.LatestApiVersion });

  let remainingCents = maxRefundCents;
  for (const row of eligible) {
    const refundableCents = Math.max(0, Math.round((row.amount - (row.amount_refunded ?? 0)) * 100));
    const refundCents = remainingCents === undefined ? refundableCents : Math.min(refundableCents, remainingCents);
    if (refundCents <= 0) continue;
    try {
      const isPartial = refundCents < refundableCents;
      const refund = await stripe.refunds.create(
        {
          payment_intent: row.stripe_payment_intent_id!,
          ...(isPartial ? { amount: refundCents } : {}),
          metadata: { request_id: String(requestId), refund_reason: reason },
        },
        // Full refunds keep the original key so a retry across deploys cannot double-refund.
        {
          idempotencyKey: idempotencyScope
            ? `request-refund:${requestId}:${row.stripe_payment_intent_id}:${idempotencyScope}${isPartial ? `:${refundCents}` : ""}`
            : `request-refund:${requestId}:${row.stripe_payment_intent_id}${isPartial ? `:${refundCents}` : ""}`,
        },
      );
      result.refunded++;
      result.amount += refundCents / 100;
      if (!result.stripeRefundId && refund?.id) result.stripeRefundId = refund.id;
      if (remainingCents !== undefined) remainingCents -= refundCents;
      logger.info(
        { request_id: requestId, payment_transaction_id: row.id, amount: refundCents / 100, reason },
        "request-refund: Pay Now payment refunded",
      );
    } catch (err) {
      result.failed++;
      logger.error(
        { err, request_id: requestId, payment_transaction_id: row.id, reason },
        "request-refund: Stripe refund failed — manual follow-up required",
      );
    }
  }
  return result;
}
