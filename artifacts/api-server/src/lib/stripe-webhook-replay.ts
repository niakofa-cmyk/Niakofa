/**
 * Stripe webhook replay guard.
 *
 * Stripe delivers events at-least-once: the same event id can arrive again
 * after a timeout, a retry, or a manual resend from the dashboard. The
 * webhook route records every delivery in stripe_webhook_events and flips
 * the row to 'processed' only after the full handler succeeds. Before this
 * guard, a duplicate delivery of an already-processed event re-ran the
 * entire handler and relied on each branch's own ad-hoc idempotency; not
 * every branch has one (e.g. amount_capturable re-retrieves and re-releases,
 * payout/transfer recording re-enters reconciliation).
 *
 * Rule: only a prior row in the terminal 'processed' state proves the event
 * was fully handled, so only that state skips reprocessing. 'received' and
 * 'failed' rows must process again — that is exactly Stripe's retry path
 * after a 500. A missing row (first delivery, or the diagnostic audit read
 * failed) also processes: the audit table must never block a legitimate
 * financial event.
 */
export const WEBHOOK_PROCESSED_STATUS = "processed";

export function isProcessedWebhookReplay(
  priorProcessingStatus: string | null | undefined,
): boolean {
  return priorProcessingStatus === WEBHOOK_PROCESSED_STATUS;
}

/** Extract the prior processing_status from a db.execute result, tolerating
 * both the { rows: [...] } driver shape and a bare row array. */
export function priorWebhookStatusFromResult(
  result: unknown,
): string | null {
  const rows = Array.isArray(result)
    ? result
    : (result as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const first = rows[0] as { processing_status?: unknown } | null;
  return typeof first?.processing_status === "string"
    ? first.processing_status
    : null;
}
