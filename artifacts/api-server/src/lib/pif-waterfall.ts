// PIF waterfall (owner correction 2026-12-30): Pay It Forward keeps BOTH
// mechanisms under the PIF name — sponsor-secured pay for a neighbor AND
// community-pool-funded pay-and-repay — with the pool as the SECOND fund
// in the waterfall (sponsors first, pool second) so PIF is always
// available.
//
// Slices 1–4 bounded how much the pool may front at creation (per-request
// cap, one outstanding front, health-band throttling, weekly cap). This
// module settles the ORDER at completion: when approved sponsor
// allocations stand behind a request, the front draws those budgets
// first — one ledger leg per budget, consumed FIFO in allocation order —
// and the pool fronts only what sponsors did not cover. Helpers are paid
// the full pledge either way; only the funding source changes.

export interface SponsorAllocationSlice {
  budget_id: number;
  amount: string | number;
}

export interface PifFrontLeg {
  budget_id: number;
  amount: number;
}

export interface PifFrontPlan {
  /** Sponsor legs in allocation order; amounts sum to sponsor_total. */
  sponsor_legs: PifFrontLeg[];
  /** Total covered by sponsors (first in the waterfall). */
  sponsor_total: number;
  /** Remainder the pool fronts (second in the waterfall). */
  pool_portion: number;
  /** The full pledge the helpers receive. */
  total: number;
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Plan a PIF completion front: sponsors first, pool second.
 *
 * Allocations are consumed in the order given (callers order by
 * allocation id, so the oldest approved allocation settles first), each
 * capped at what the pledge still needs. Invalid rows (non-finite,
 * non-positive, or a non-positive budget id) are skipped, duplicate
 * budgets are merged, and sponsor coverage never exceeds the pledge —
 * a pledge of $0 (or less) plans no legs and no pool portion.
 */
export function planPifFront(
  pledge: number,
  allocations: SponsorAllocationSlice[],
): PifFrontPlan {
  const total = Number.isFinite(pledge) && pledge > 0 ? roundMoney(pledge) : 0;
  if (total <= 0) {
    return { sponsor_legs: [], sponsor_total: 0, pool_portion: 0, total: 0 };
  }

  const legs: PifFrontLeg[] = [];
  let remaining = total;
  for (const allocation of allocations) {
    if (remaining <= 0) break;
    const budgetId = allocation.budget_id;
    if (!Number.isInteger(budgetId) || budgetId <= 0) continue;
    const amount = Number(allocation.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const leg = roundMoney(Math.min(amount, remaining));
    if (leg <= 0) continue;
    const existing = legs.find((l) => l.budget_id === budgetId);
    if (existing) existing.amount = roundMoney(existing.amount + leg);
    else legs.push({ budget_id: budgetId, amount: leg });
    remaining = roundMoney(remaining - leg);
  }

  const sponsorTotal = roundMoney(legs.reduce((sum, leg) => sum + leg.amount, 0));
  return {
    sponsor_legs: legs,
    sponsor_total: sponsorTotal,
    pool_portion: roundMoney(total - sponsorTotal),
    total,
  };
}
