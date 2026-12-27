import { db, payoutOperationsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { executeHelperPayout } from "./payout-service";
import { logger } from "./logger";

/**
 * Runs a payout that was held because requester funding was not yet confirmed.
 * Safe to race the retry worker: both reuse the same operation and Stripe keys.
 */
export async function releaseHeldPayout(requestId: number): Promise<void> {
  try {
    const operations = await db
      .select()
      .from(payoutOperationsTable)
      .where(eq(payoutOperationsTable.request_id, requestId));
    for (const operation of operations) {
      if (operation.state === "completed") continue;
      await executeHelperPayout({
        request_id: operation.request_id,
        helper_id: operation.helper_id,
        requester_id: operation.requester_id,
        amount_cents: operation.amount_cents,
        platform_fee_cents: operation.platform_fee_cents,
        stripe_account_id: operation.stripe_account_id,
        request_title: "",
      }, 1);
    }
  } catch (err) {
    logger.error({ err, request_id: requestId }, "held payout release failed after payment confirmation");
  }
}
