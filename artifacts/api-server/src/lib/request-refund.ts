import Stripe from "stripe";
import { db, paymentTransactionsTable } from "@workspace/db";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { getStripeSecretKey } from "./stripe-config";
import { logger } from "./logger";

/**
 * Refund a requester's confirmed Pay Now (immediate) payment when the
 * request ends without the work happening — requester cancels, the open
 * request expires unclaimed, or payment lands after cancellation/expiry.
 *
 * Before this, all three paths kept the money: cancel/expiry never issued
 * a Stripe refund, so a requester who paid up front and got no helper
 * silently funded the platform balance.
 *
 * Safety:
 * - Only 'immediate' transactions in state 'completed' (webhook-confirmed)
 *   with a PaymentIntent and no helper transfer yet. If a transfer already
 *   went out the helper was paid for completed work — never auto-refund.
 * - Stripe idempotency key is one-per-request-per-intent, so retries of
 *   cancel/expiry/webhook cannot double-refund.
 * - amount_refunded is NOT updated here; the charge.refunded webhook owns
 *   the cumulative watermark and wallet/pool reversals.
 * - Never throws: callers (cancel response, cleanup worker, webhook) must
 *   not fail because a refund attempt failed. Failures are logged for
 *   manual follow-up and reported in the result.
 */
export interface RequestRefundResult {
  /** Refunds successfully created (or already created under the same key). */
  refunded: number;
  /** Eligible payments whose refund attempt failed — needs manual follow-up. */
  failed: number;
  /** Total dollars covered by successful refunds. */
  amount: number;
}

export async function refundImmediatePaymentForRequest(
  requestId: number,
  reason: string,
  stripeClient?: Stripe,
): Promise<RequestRefundResult> {
  const result: RequestRefundResult = { refunded: 0, failed: 0, amount: 0 };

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

  for (const row of eligible) {
    try {
      await stripe.refunds.create(
        {
          payment_intent: row.stripe_payment_intent_id!,
          metadata: { request_id: String(requestId), refund_reason: reason },
        },
        { idempotencyKey: `request-refund:${requestId}:${row.stripe_payment_intent_id}` },
      );
      result.refunded++;
      result.amount += row.amount - (row.amount_refunded ?? 0);
      logger.info(
        { request_id: requestId, payment_transaction_id: row.id, amount: row.amount, reason },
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
