import { describe, it, expect } from "@jest/globals";
import { readFileSync } from "node:fs";

// PIF fronting reserve (adopted design): pool fronts for Pay It Forward
// draw ONLY from the revolving fronting reserve bucket. These source
// contracts keep both settlement paths gated — and keep the gate off
// the funds it must never touch (sponsor legs, hub reserves, guaranteed
// minimums, cancellation entries) — from regressing.
const poolSrc = readFileSync(new URL("../lib/community-pool.ts", import.meta.url), "utf8");
const reserveSrc = readFileSync(new URL("../lib/pif-fronting-reserve.ts", import.meta.url), "utf8");

describe("PIF fronting reserve — settlement gate", () => {
  it("the reserve is derived from ledger sums by the pure module", () => {
    expect(poolSrc).toContain("getPifFrontingReserveBalance");
    expect(poolSrc).toContain("computeFrontingReserveBalance");
    expect(reserveSrc).toContain("PIF_FRONTING_RESERVE_EARMARK_SHARE = 0.7");
  });

  it("only general contributions endow the reserve (no hub, no government money)", () => {
    expect(poolSrc).toContain("AND ${communityPoolLedgerTable.government_budget_id} IS NULL");
    expect(poolSrc).toContain("AND ${communityPoolLedgerTable.government_sponsor_id} IS NULL");
  });

  it("repayments are counted as reserve inflows (recycling)", () => {
    expect(poolSrc).toContain("AND ${communityPoolLedgerTable.entry_type} = 'pledge_repayment'");
    expect(poolSrc).toContain("Repayments recycle into the PIF fronting reserve at");
  });

  it("the single-helper path gates helper_front on the reserve", () => {
    expect(poolSrc).toContain('if (entryType === "helper_front") {\n          const frontingReserve = await getPifFrontingReserveBalance(tx, communityId);');
    expect(poolSrc).toContain("PIF fronting reserve insufficient — pool fronts draw only from the fronting reserve");
  });

  it("the split path gates only the pool leg, after sponsor legs settle", () => {
    expect(poolSrc).toContain('if (entryType === "helper_front" && poolPortion > 0) {');
    expect(poolSrc).toContain("PIF fronting reserve insufficient for the pool leg");
  });
});
