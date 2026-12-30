/**
 * Wallet-tip idempotency decision (POST /requests/:id/tip-wallet).
 *
 * A wallet tip moves real goodwill balance between two users. Before this
 * contract the endpoint carried no operation key, so a client retry after a
 * timeout — or a double submit that slipped past the modal's local guard —
 * debited the requester and credited the helper a second time for the same
 * intended tip. The completion endpoint already solves the same problem with
 * an Idempotency-Key header; tips now use the same pattern, backed by the
 * transactions table's existing (user_id, idempotency_key) unique index.
 *
 * The sender's "tip_sent" ledger row stores the key. On a keyed retry this
 * pure classifier decides what the stored row means for the new attempt:
 *  - "replay":   same request and same amount — the tip already landed;
 *                answer success without moving money again.
 *  - "conflict": the key was already spent on a different request or amount;
 *                reject so one key can never silently mean two tips.
 *  - "none":     no stored row — proceed with the transfer.
 */
export interface StoredTipSentRow {
  request_id: number | null;
  /** Ledger amount in dollars; tip_sent rows are negative (money out). */
  amount: number;
}

export type TipKeyDecision = "none" | "replay" | "conflict";

export function classifyTipKeyReuse(
  stored: StoredTipSentRow | undefined | null,
  requestId: number,
  tipAmountCents: number,
): TipKeyDecision {
  if (!stored) return "none";
  const storedCents = Math.round(Math.abs(stored.amount) * 100);
  if (stored.request_id === requestId && storedCents === tipAmountCents) {
    return "replay";
  }
  return "conflict";
}

/** Header bound, mirroring the completion endpoint's Idempotency-Key rule. */
export function isValidTipOperationKey(key: string): boolean {
  return key.length <= 128;
}
