import { z } from "zod";

// Money amounts arriving from clients must be exact cents. A fractional-cent
// value (tip_amount_cents: 50.5, cashout amount: 1.005) used to pass the
// range checks, debit the wallet by a sub-cent amount, and then disagree
// with the rounded cent amount sent to Stripe / shown in the ledger —
// leaving unspendable residue and ledger-vs-payout drift.
export const TipWalletBody = z.object({
  tip_amount_cents: z.number().int().min(50).max(10_000),
});

// Cross-hub crisis pledge (POST /griot/hubs/:id/pledges). The amount is
// charged via Stripe as Math.round(amount * 100) but stored/credited at
// face value, so a sub-cent amount (10.005) charged $10.01 while the
// ledger recorded $10.005, and a sub-50-cent amount rounded to a Stripe
// charge below its minimum and surfaced as a 502. from_hub_id must be a
// whole hub id, not a fraction that can never match a hub.
export const HUB_PLEDGE_MAX_AMOUNT = 5000;
export const HubPledgeBody = z.object({
  from_hub_id: z.number().int().positive(),
  amount: z.number().finite().min(0.5).max(HUB_PLEDGE_MAX_AMOUNT)
    .refine(isExactCentAmount, "amount must be a whole number of cents"),
  message: z.string().max(500).optional(),
});

// Recurring help requests (POST /recurring). pay_it_forward_amount is copied
// onto every fired occurrence, where it becomes the amount charged via
// Stripe (Math.round(amount * 100)) and the amount recorded in the pool /
// pledge ledger at face value — a sub-cent value (10.005) would charge
// $10.01 while the ledger recorded $10.005, on every occurrence.
export const RecurringPayAmount = z.number().finite().min(1).max(500)
  .refine(isExactCentAmount, "amount must be a whole number of cents");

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

// Honor-system pledge payment (POST /users/:id/pledge). The generated body
// schema only requires amount >= 0.01, so a sub-cent amount drifted
// pledge_paid/ledger by residue and an amount above the outstanding balance
// inflated pledge_paid past pledge_amount (negative outstanding, distorted
// pool runway) — the wallet UI caps at outstanding, but the API did not.
// Compare in whole cents so float representation never rejects paying the
// exact remaining balance.
export function isValidPledgePaymentAmount(
  amount: unknown,
  pledgeAmount: unknown,
  pledgePaid: unknown,
): amount is number {
  if (!isExactCentAmount(amount) || amount <= 0) return false;
  if (typeof pledgeAmount !== "number" || !Number.isFinite(pledgeAmount) || pledgeAmount <= 0) return false;
  const paid = pledgePaid == null ? 0 : pledgePaid;
  if (typeof paid !== "number" || !Number.isFinite(paid) || paid < 0) return false;
  const outstandingCents = Math.round(pledgeAmount * 100) - Math.round(paid * 100);
  return Math.round(amount * 100) <= outstandingCents;
}

// Gov-sponsor pledge subsidy (POST /gov-sponsors/:id/subsidize-pledge). The
// amount defaults to the full outstanding balance; an explicit amount must
// be exact cents and may not exceed what is still owed — previously any
// positive amount was credited to the pool and the whole pledge was marked
// forgiven, so a $1 subsidy erased a $50 pledge (pool underfunded) and a
// $500 subsidy over-credited the pool against a $50 obligation. A partial
// subsidy only pays the pledge down; forgiveness requires full coverage.
export function resolvePledgeSubsidy(
  rawAmount: unknown,
  pledgeAmount: unknown,
  pledgePaid: unknown,
): { amount: number; outstanding: number; fullyCovers: boolean } | null {
  if (typeof pledgeAmount !== "number" || !Number.isFinite(pledgeAmount) || pledgeAmount <= 0) return null;
  const paid = pledgePaid == null ? 0 : pledgePaid;
  if (typeof paid !== "number" || !Number.isFinite(paid) || paid < 0) return null;
  const outstandingCents = Math.round(pledgeAmount * 100) - Math.round(paid * 100);
  if (outstandingCents <= 0) return null;
  const amount = rawAmount == null ? outstandingCents / 100 : rawAmount;
  if (!isValidPledgePaymentAmount(amount, pledgeAmount, pledgePaid)) return null;
  const amountCents = Math.round(amount * 100);
  return {
    amount: amountCents / 100,
    outstanding: outstandingCents / 100,
    fullyCovers: amountCents === outstandingCents,
  };
}

// Admin community pool settings (POST/PATCH /admin/communities). hourly_rate
// is the county livable-wage floor behind every guaranteed-minimum payout in
// that community, so it shares the global pool_minimum_hourly_rate cap (999);
// target_reserve_amount is the denominator of the pool-health wage multiplier
// and the readiness target. Both were any positive finite number: a sub-cent
// rate drifted every payout it touched, and an unbounded value (1e308) either
// promised an unpayable minimum or overflowed the real column into a 500.
export const COMMUNITY_HOURLY_RATE_MAX = 999;
export const COMMUNITY_TARGET_RESERVE_MAX = 10_000_000;

export function isValidCommunityHourlyRate(amount: unknown): amount is number {
  return isExactCentAmount(amount) && amount > 0 && amount <= COMMUNITY_HOURLY_RATE_MAX;
}

export function isValidCommunityTargetReserve(amount: unknown): amount is number {
  return isExactCentAmount(amount) && amount > 0 && amount <= COMMUNITY_TARGET_RESERVE_MAX;
}

// Global pool wage settings. pool_minimum_hourly_rate is the platform wage
// floor behind every guaranteed-minimum payout and pool_guaranteed_minimum
// is the flat floor; both were capped but accepted sub-cent values (15.005),
// drifting every payout computed from them. The flat minimum may
// legitimately be 0 (hourly-only floor). §11 item 2.6 retired both keys
// from the admin settings surface (PATCH /admin/pool-settings rejects
// them); these validators remain for the pool engine's stored-value caps
// and their unit tests until the guaranteed-minimum path itself retires.
export const POOL_MINIMUM_HOURLY_RATE_MAX = 999;
export const POOL_GUARANTEED_MINIMUM_MAX = 9999;

export function isValidPoolMinimumHourlyRate(amount: unknown): amount is number {
  return isExactCentAmount(amount) && amount > 0 && amount <= POOL_MINIMUM_HOURLY_RATE_MAX;
}

export function isValidPoolGuaranteedMinimum(amount: unknown): amount is number {
  return isNonNegativeExactCentAmount(amount, POOL_GUARANTEED_MINIMUM_MAX);
}

// Civic need completion (PATCH /civic/needs/:id/complete). final_cost becomes
// the NET30 invoice to the sponsor, but it was bounded only by the $100,000
// absolute cap — a claimant could invoice far above the estimated_cost the
// sponsor authorized when posting. When the sponsor set an estimate, the
// invoice may not exceed it (whole-cent comparison). With no estimate there
// is no authorized bound to enforce; the sponsor still reviews the pending
// invoice before it is paid.
export function isCivicFinalCostWithinEstimate(
  finalCost: unknown,
  estimatedCost: string | number | null | undefined,
): boolean {
  if (estimatedCost == null) return true;
  const estimate = typeof estimatedCost === "string" ? Number(estimatedCost) : estimatedCost;
  if (!Number.isFinite(estimate) || estimate < 0) return false;
  if (!isExactCentAmount(finalCost) || finalCost < 0) return false;
  return Math.round(finalCost * 100) <= Math.round(estimate * 100);
}
