// PIF waterfall (owner correction 2026-12-30): Pay It Forward keeps BOTH
// mechanisms under the PIF name — sponsor-secured pay for a neighbor AND
// community-pool-funded pay-and-repay — with the pool as the SECOND fund
// in the waterfall (sponsors first, pool second).
//
// Slices 1–5 bounded creation (caps, one outstanding front, health-band
// throttling, weekly cap) and settled the sponsor-first ordering. This
// module defines the revolving FRONTING RESERVE the pool leg draws from
// (adopted design, plan archive §"OWNER CORRECTION — Pay It Forward
// keeps BOTH funding mechanisms"):
//
//   "Revolving fronting reserve: inside each community pool, a separate
//    ledger bucket (PIF fronting reserve) distinct from the hardship-
//    grant bucket and from pledge_reserved. Pool fronts for PIF draw
//    ONLY from this reserve."
//   "Inflow earmarks: of any pool seed, the majority (recommend ~70%)
//    endows the fronting reserve…"
//   "Repayment recycles: repayments flow back into the fronting
//    reserve, so the same dollars fund the next neighbor."
//
// The bucket is DERIVED from the append-only ledger, the same pattern
// as the hub and government-budget reserves (live sums over scoped
// rows — no denormalised balance column to drift):
//
//   reserve = clamp(
//     EARMARK_SHARE × general contributions        (seed/contribution inflow)
//     + pledge repayments                          (recycled at 100%)
//     − pool-leg helper_front debits               (fronts already drawn),
//     0, unrestricted pool balance)
//
// "General" contributions are sponsor_contribution credits with no hub
// tag and no government sponsor/budget tag: hub money is ring-fenced
// for its hub, government money settles through its own budget reserve
// (waterfall slice 5), and neither endows the general fronting reserve.
// Sponsor legs of a front are tagged with their government_budget_id,
// so only the untagged pool leg counts as a reserve draw. Legacy rows
// follow the same rule: pre-slice pool fronts were untagged debits and
// count as draws; pre-slice general contributions earmark at the same
// share. The reserve can never exceed the unrestricted balance — it is
// a bucket INSIDE the pool, not new money — and never goes negative.
//
// The 70% share is the adopted package's recommended figure ("recommend
// ~70%"); like the derived $90 weekly cap and $15 low-band cap in
// earlier slices, it is open for DeAndre to amend.

/** Share of a general pool contribution earmarked to the fronting reserve. */
export const PIF_FRONTING_RESERVE_EARMARK_SHARE = 0.7;

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function cleanAmount(value: number): number {
  return Number.isFinite(value) && value > 0 ? roundMoney(value) : 0;
}

/** Reserve dollars endowed by one general contribution. */
export function frontingReserveEarmark(contribution: number): number {
  return roundMoney(cleanAmount(contribution) * PIF_FRONTING_RESERVE_EARMARK_SHARE);
}

export interface FrontingReserveInputs {
  /** Sum of general (non-hub, non-government) sponsor_contribution credits. */
  generalContributions: number;
  /** Sum of pledge_repayment credits (recycled into the reserve at 100%). */
  repayments: number;
  /** Sum of pool-leg helper_front debits, as a positive total drawn. */
  poolFrontsDrawn: number;
  /** Pool balance minus hub and government reserves — the bucket's ceiling. */
  unrestrictedBalance: number;
}

/**
 * Live fronting-reserve balance for one community pool. Pure: callers
 * supply the ledger sums so the figure is testable and auditable.
 */
export function computeFrontingReserveBalance(inputs: FrontingReserveInputs): number {
  const endowed =
    frontingReserveEarmark(inputs.generalContributions) +
    cleanAmount(inputs.repayments) -
    cleanAmount(inputs.poolFrontsDrawn);
  const ceiling = Number.isFinite(inputs.unrestrictedBalance)
    ? roundMoney(inputs.unrestrictedBalance)
    : 0;
  if (ceiling <= 0) return 0;
  return Math.max(0, Math.min(ceiling, roundMoney(endowed)));
}

/** True when the pool leg of a PIF front fits inside the fronting reserve. */
export function frontFitsFrontingReserve(poolPortion: number, reserveBalance: number): boolean {
  if (!(poolPortion > 0)) return true;
  return Math.round(poolPortion * 100) <= Math.round(cleanAmount(reserveBalance) * 100);
}
