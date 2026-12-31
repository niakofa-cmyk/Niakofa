import { describe, it, expect } from "@jest/globals";
import { planPifFront } from "../pif-waterfall.js";

// PIF waterfall (owner correction 2026-12-30): sponsors FIRST, pool
// SECOND. The plan decides, at completion, how much of a Pay It Forward
// pledge settles against approved sponsor budgets before the community
// pool fronts the remainder. Helpers receive the full pledge either
// way — the plan only orders the funding sources.
describe("planPifFront — sponsors first, pool second", () => {
  it("fronts the full pledge from the pool when no sponsor stands behind the request", () => {
    const plan = planPifFront(30, []);
    expect(plan.sponsor_legs).toEqual([]);
    expect(plan.sponsor_total).toBe(0);
    expect(plan.pool_portion).toBe(30);
    expect(plan.total).toBe(30);
  });

  it("settles the full pledge from a sponsor allocation that covers it", () => {
    const plan = planPifFront(25, [{ budget_id: 7, amount: "25.00" }]);
    expect(plan.sponsor_legs).toEqual([{ budget_id: 7, amount: 25 }]);
    expect(plan.sponsor_total).toBe(25);
    expect(plan.pool_portion).toBe(0);
  });

  it("caps an oversized sponsor allocation at the pledge", () => {
    const plan = planPifFront(20, [{ budget_id: 3, amount: 50 }]);
    expect(plan.sponsor_total).toBe(20);
    expect(plan.pool_portion).toBe(0);
    expect(plan.total).toBe(20);
  });

  it("fronts only the remainder from the pool after a partial sponsor allocation", () => {
    const plan = planPifFront(30, [{ budget_id: 5, amount: 12.5 }]);
    expect(plan.sponsor_legs).toEqual([{ budget_id: 5, amount: 12.5 }]);
    expect(plan.sponsor_total).toBe(12.5);
    expect(plan.pool_portion).toBe(17.5);
  });

  it("consumes multiple budgets FIFO in allocation order", () => {
    const plan = planPifFront(30, [
      { budget_id: 1, amount: 10 },
      { budget_id: 2, amount: 15 },
      { budget_id: 3, amount: 10 },
    ]);
    expect(plan.sponsor_legs).toEqual([
      { budget_id: 1, amount: 10 },
      { budget_id: 2, amount: 15 },
      { budget_id: 3, amount: 5 },
    ]);
    expect(plan.sponsor_total).toBe(30);
    expect(plan.pool_portion).toBe(0);
  });

  it("merges duplicate allocations from the same budget into one leg", () => {
    const plan = planPifFront(30, [
      { budget_id: 4, amount: 5 },
      { budget_id: 4, amount: 6 },
    ]);
    expect(plan.sponsor_legs).toEqual([{ budget_id: 4, amount: 11 }]);
    expect(plan.pool_portion).toBe(19);
  });

  it("skips invalid allocations (bad budget, non-positive or non-finite amount)", () => {
    const plan = planPifFront(30, [
      { budget_id: 0, amount: 10 },
      { budget_id: -2, amount: 10 },
      { budget_id: 2.5, amount: 10 },
      { budget_id: 8, amount: 0 },
      { budget_id: 9, amount: "not-a-number" },
      { budget_id: 10, amount: 7 },
    ]);
    expect(plan.sponsor_legs).toEqual([{ budget_id: 10, amount: 7 }]);
    expect(plan.pool_portion).toBe(23);
  });

  it("plans nothing for a $0 or negative pledge", () => {
    for (const pledge of [0, -5, NaN]) {
      const plan = planPifFront(pledge, [{ budget_id: 1, amount: 10 }]);
      expect(plan).toEqual({ sponsor_legs: [], sponsor_total: 0, pool_portion: 0, total: 0 });
    }
  });

  it("keeps cent precision across legs and remainder", () => {
    const plan = planPifFront(10.01, [
      { budget_id: 1, amount: 3.33 },
      { budget_id: 2, amount: 3.33 },
    ]);
    expect(plan.sponsor_total).toBe(6.66);
    expect(plan.pool_portion).toBe(3.35);
    expect(plan.sponsor_total + plan.pool_portion).toBe(plan.total);
  });
});
