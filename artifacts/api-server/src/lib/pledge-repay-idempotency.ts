/**
 * Pledge-repayment idempotency decision (POST /requests/:id/pledge-repay).
 *
 * A repayment debits the requester's benevolence wallet and credits the
 * community pool, so the endpoint accepts an Idempotency-Key and reserves
 * it on the repayment's transactions row (the table's existing
 * (user_id, idempotency_key) unique index). Before this contract the
 * replay lookup matched ANY stored row carrying the key — regardless of
 * which request it repaid, what amount it moved, or even which endpoint
 * created it (a wallet-tip row shares the same key space) — and answered
 * 200 "Repayment already recorded" for a request that was never repaid.
 * The in-transaction conflict branch had the same flaw and reported the
 * NEW amount as paid even though no money had moved.
 *
 * This pure classifier scopes a stored row to the operation it can prove
 * (the same scoping the retired wallet-tip classifier used):
 *  - "replay":   a pledge_repayment row for the same request and the
 *                same amount — the repayment already landed; answer
 *                success without moving money again.
 *  - "conflict": the key was already spent on anything else (a different
 *                request, a different amount, or another endpoint's
 *                ledger row); reject 409 so one key can never silently
 *                mean two operations.
 *  - "none":     no stored row — proceed with the repayment.
 */
export interface StoredPledgeRepayRow {
  request_id: number | null;
  /** Ledger amount in dollars; pledge_repayment rows are negative (money out). */
  amount: number;
  type: string;
}

export type PledgeRepayKeyDecision = "none" | "replay" | "conflict";

export function classifyPledgeRepayKeyReuse(
  stored: StoredPledgeRepayRow | undefined | null,
  requestId: number,
  amountCents: number,
): PledgeRepayKeyDecision {
  if (!stored) return "none";
  const storedCents = Math.round(Math.abs(stored.amount) * 100);
  if (
    stored.type === "pledge_repayment"
    && stored.request_id === requestId
    && storedCents === amountCents
  ) {
    return "replay";
  }
  return "conflict";
}
