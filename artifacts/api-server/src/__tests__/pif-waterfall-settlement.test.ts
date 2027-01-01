import { describe, it, expect } from "@jest/globals";
import { readFileSync, existsSync } from "node:fs";

// PIF waterfall settlement RETIRED (§11 item 3, slice 4: fronts -> cost
// coverage). The sponsors-first / pool-second waterfall existed to pay a
// helper the pledge amount at completion. Under the adopted free
// mutual-aid model completion pays no helper: help is never paid, and
// the cost fund covers documented costs only, on receipt approval. These
// contracts pin the retirement and keep the surviving pieces straight:
// sponsor allocations still surface on request reads as secured cost
// support (amount only), and migration 0215 stays as ledger history.
const requestsSrc = readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");
const poolSrc = readFileSync(new URL("../lib/community-pool.ts", import.meta.url), "utf8");
const sponsorSrc = readFileSync(new URL("../lib/request-sponsor-funding.ts", import.meta.url), "utf8");
const migrationSrc = readFileSync(new URL("../../../../lib/db/migrations/0215_pif_sponsor_first_front.sql", import.meta.url), "utf8");

describe("PIF waterfall — completion settlement retired", () => {
  it("completion no longer plans or pays a helper front", () => {
    expect(requestsSrc).not.toContain("planPifFront");
    expect(requestsSrc).not.toContain("payHelpersFromPool");
    expect(requestsSrc).not.toContain("getApprovedSponsorAllocations");
    expect(requestsSrc).not.toContain("Paid by the Community Pool");
    expect(requestsSrc).toContain("fronts → cost coverage");
  });

  it("the split-front payer and the waterfall planner modules are gone", () => {
    expect(poolSrc).not.toContain("export async function payHelpersFromPool");
    expect(existsSync(new URL("../lib/pif-waterfall.ts", import.meta.url))).toBe(false);
  });

  it("sponsor allocations survive only as request-read cost support", () => {
    expect(sponsorSrc).toContain("getApprovedSponsorFundingByRequestIds");
    expect(sponsorSrc).not.toContain("getApprovedSponsorAllocations");
    expect(requestsSrc).toContain("sponsor_funded_amount");
  });

  it("migration 0215 remains as historical ledger structure", () => {
    expect(migrationSrc).toContain("uq_pool_ledger_front_per_request_budget");
    expect(migrationSrc).toContain('COALESCE("government_budget_id", 0)');
  });
});
