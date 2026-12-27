import { z } from "zod";

// Money amounts arriving from clients must be exact cents. A fractional-cent
// value (tip_amount_cents: 50.5, cashout amount: 1.005) used to pass the
// range checks, debit the wallet by a sub-cent amount, and then disagree
// with the rounded cent amount sent to Stripe / shown in the ledger —
// leaving unspendable residue and ledger-vs-payout drift.
export const TipWalletBody = z.object({
  tip_amount_cents: z.number().int().min(50).max(10_000),
});

// True when a dollar amount is a finite number expressible in whole cents
// (within float representation error, e.g. 19.99 * 100 = 1998.999...).
export function isExactCentAmount(amount: unknown): amount is number {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return false;
  const cents = amount * 100;
  return Math.abs(cents - Math.round(cents)) < 1e-6;
}

// True for a zero-or-more exact-cent amount within a caller-set cap. Civic
// need costs use this: estimated_cost becomes the fallback NET30 invoice
// amount and final_cost becomes the invoice itself, so sub-cent, non-finite
// (NaN/Infinity passed the old `typeof number && >= 0` checks), or unbounded
// values must never reach the invoice.
export function isNonNegativeExactCentAmount(amount: unknown, maxAmount: number): amount is number {
  return isExactCentAmount(amount) && amount >= 0 && amount <= maxAmount;
}
