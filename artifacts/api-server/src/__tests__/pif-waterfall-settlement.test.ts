import { describe, it, expect } from "@jest/globals";
import { readFileSync } from "node:fs";

// PIF waterfall settlement (owner correction 2026-12-30: sponsors
// FIRST, pool SECOND). Before this slice a Pay It Forward completion
// fronted the full pledge from the pool's unrestricted balance even
// when an approved sponsor allocation stood behind the exact request.
// These source contracts keep the settlement ordering — and its
// per-budget ledger legs — from regressing.
const requestsSrc = readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");
const poolSrc = readFileSync(new URL("../lib/community-pool.ts", import.meta.url), "utf8");
const sponsorSrc = readFileSync(new URL("../lib/request-sponsor-funding.ts", import.meta.url), "utf8");
const migrationSrc = readFileSync(new URL("../../../../lib/db/migrations/0215_pif_sponsor_first_front.sql", import.meta.url), "utf8");

describe("PIF waterfall — sponsors settle before the pool fronts", () => {
  it("completion plans the front through the waterfall planner", () => {
    expect(requestsSrc).toContain("planPifFront");
    expect(requestsSrc).toContain("getApprovedSponsorAllocations");
    expect(requestsSrc).toContain("sponsorLegs:");
  });

  it("sponsor allocations are read per budget, oldest first, approved only", () => {
    expect(sponsorSrc).toContain("getApprovedSponsorAllocations");
    expect(sponsorSrc).toContain('eq(governmentRequestFundingTable.status, "approved")');
    expect(sponsorSrc).toContain("asc(governmentRequestFundingTable.id)");
  });

  it("the pool settles each sponsor leg against its own budget reserve", () => {
    expect(poolSrc).toContain("getGovernmentBudgetReservedBalance");
    expect(poolSrc).toContain("government_budget_id: leg.budgetId");
    expect(poolSrc).toContain("Sponsor budget funded helper payment (PIF waterfall: sponsors first)");
  });

  it("the pool leg is only the remainder after sponsor funding", () => {
    expect(poolSrc).toContain("const poolPortion = roundMoney(totalAmount - sponsorTotal)");
    expect(poolSrc).toContain("Pool fronted the remainder after sponsor funding");
  });

  it("migration 0215 relaxes the front guard to one leg per (request, budget bucket)", () => {
    expect(migrationSrc).toContain("uq_pool_ledger_front_per_request_budget");
    expect(migrationSrc).toContain('COALESCE("government_budget_id", 0)');
    expect(migrationSrc).toContain('DROP INDEX IF EXISTS "uq_pool_ledger_front_per_request"');
  });
});
