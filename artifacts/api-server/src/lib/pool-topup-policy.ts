// Payout policy P2 (adopted 2026-12-30): the Community Pool's
// guaranteed-minimum top-up is capped at 1x what the requester paid, and
// attaches to PAID requests only.
//
// Rationale (triangulated package, items 4 + 10): a 1x cap limits per-job
// pool extraction — the pool never puts in more than the requester did.
// Zero-pay requests (Goodwill, or a Pay It Forward request with no pledge)
// get NO top-up from this path: 1x of $0 is $0, and paying a full
// guaranteed minimum on every $0 request would let colluding pairs drain
// the pool. Zero-pay hardship requests are served by the separate
// pool-funded pathway (the PIF front pays the pledge itself; a dedicated
// hardship pathway is a later slice), not by the top-up.
//
// `requesterPaid` is the amount the requester committed on the request
// (pay_it_forward_amount: the Pay Now amount for immediate requests, the
// pledge for pay_it_forward requests — the pool fronts it and the
// requester repays it, so it counts as paid). Goodwill carries no amount.

export interface PoolTopUpInput {
  paymentType: string | null | undefined;
  /** Amount the requester committed on this request, in dollars. */
  requesterPaid: number | null | undefined;
  /** Amount already counted toward the guaranteed minimum, in dollars. */
  effectivePaid: number;
  /** The guaranteed minimum for this request, in dollars. */
  minimum: number;
}

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Returns the pool top-up to pay toward the guaranteed minimum, in
 * dollars (0 when no top-up attaches). Never negative, never more than
 * the gap below the minimum, never more than 1x the requester's payment.
 */
export function computeGuaranteedMinimumTopUp(input: PoolTopUpInput): number {
  const { paymentType, requesterPaid, effectivePaid, minimum } = input;
  if (!(minimum > 0)) return 0;
  const gap = roundMoney(minimum - effectivePaid);
  if (gap <= 0) return 0;
  // Paid requests only: immediate Pay Now, or Pay It Forward with an
  // actual pledge. Goodwill and zero-pledge requests attach no top-up.
  const isPaidRequest =
    paymentType === "immediate" ||
    (paymentType === "pay_it_forward" && (requesterPaid ?? 0) > 0);
  if (!isPaidRequest) return 0;
  const paid = requesterPaid ?? 0;
  if (!(paid > 0)) return 0;
  // 1x cap: pool matches at most what the requester put in.
  return roundMoney(Math.min(gap, paid));
}

/**
 * Amount to record in the insufficient-pool queue (pool_pending_minimums)
 * when the capped top-up above cannot be paid because the pool ran dry.
 *
 * The queue stores EXACTLY the capped top-up that failed to pay — never a
 * recomputed figure. The pre-P2 queue path derived the owed amount as
 * `minimum - pledge` for pay_it_forward requests, which silently bypassed
 * the 1x cap: a $8 pledge against a $30 minimum queued $22 owed, while the
 * live payment path would only ever have paid $8. The backfill worker pays
 * queued rows verbatim, so an over-cap queue row is an over-cap payment
 * waiting for the pool to refill. (Audit-lane flag on PR #107, 2026-12-30.)
 */
export function computeQueuedPendingMinimumOwed(input: PoolTopUpInput): number {
  return computeGuaranteedMinimumTopUp(input);
}
