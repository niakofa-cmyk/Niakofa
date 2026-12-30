/**
 * Dispute holdback for wallet cashouts (POST /wallet/cashout).
 *
 * A completed job credits the helper before any dispute is decided. Before
 * this hold, a helper who was the subject of an open dispute could cash out
 * their entire benevolence_wallet balance, so a dispute resolved against
 * them had nothing left to repay from — the requester was stranded and the
 * platform absorbed the loss (the audit's "dispute stranding" gap).
 *
 * The hold follows the settled cancellation policy of "disputed-only hold":
 * only the amount of the disputed completed job is held, not the helper's
 * whole balance. Cashouts remain allowed for the balance above the total
 * held amount, and the hold lifts automatically when the dispute reaches a
 * terminal state (resolved / dismissed) because only active statuses count.
 */

export const ACTIVE_DISPUTE_STATUSES = ["open", "under_review"] as const;

/** Sum the held amount, in cents, from disputed completed-job amounts (dollars). */
export function computeDisputeCashoutHoldCents(
  amounts: ReadonlyArray<number | null | undefined>,
): number {
  let total = 0;
  for (const amount of amounts) {
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) continue;
    total += Math.round(amount * 100);
  }
  return total;
}

export interface CashoutHoldEvaluation {
  allowed: boolean;
  /** Balance available to cash out after the hold, in cents (never negative). */
  availableCents: number;
  holdCents: number;
}

/**
 * Decide whether a cashout of `requestedAmount` (dollars) may proceed from
 * `balance` (dollars) while `holdCents` is held for active disputes.
 */
export function evaluateCashoutAgainstHold(input: {
  balance: number;
  requestedAmount: number;
  holdCents: number;
}): CashoutHoldEvaluation {
  const balanceCents = Math.round(input.balance * 100);
  const requestedCents = Math.round(input.requestedAmount * 100);
  const holdCents = Math.max(0, Math.round(input.holdCents));
  const availableCents = Math.max(0, balanceCents - holdCents);
  return {
    allowed: holdCents === 0 || requestedCents <= availableCents,
    availableCents,
    holdCents,
  };
}
