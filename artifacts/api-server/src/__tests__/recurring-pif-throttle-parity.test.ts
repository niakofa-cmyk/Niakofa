import { describe, it, expect } from "@jest/globals";
import { readFileSync } from "node:fs";

// Recurring PIF throttle parity (fundraising package gap, 2026-12-31).
// POST /requests enforces the fund-side PIF waterfall gates at
// creation — per-request cap, weekly pool-draw cap, health-band
// throttle — but recurring PIF subscriptions were only cap-checked
// when the subscription was created, so every fire bypassed the other
// gates (and legacy over-cap subscriptions bypassed all of them).
// These source contracts keep the fire-time gates in the recurring
// worker from regressing. (The one-outstanding-front gate is NOT part
// of parity anymore: it retired on both paths under §11 item 3 —
// posting is never conditioned on repayment under the free mutual-aid
// model; pif-pledge-enforcement-retired.test.ts pins its absence.)
const recurringSrc = readFileSync(new URL("../routes/recurring.ts", import.meta.url), "utf8");
const workerSrc = recurringSrc.slice(recurringSrc.indexOf("processRecurringRequests"));

describe("recurring PIF fires enforce the waterfall gates at fire time", () => {
  it("judges the front with the same helpers POST /requests uses", () => {
    expect(workerSrc).toContain("evaluatePifWeeklyCap");
    expect(workerSrc).toContain("sumPifFrontsInWindow");
    expect(workerSrc).toContain("evaluatePifFrontThrottle");
    expect(workerSrc).toContain("pifRequiredReserveDollars");
  });

  it("enforces the fund-side gates for positive PIF fronts", () => {
    expect(workerSrc).toContain('"pif_front_cap_exceeded"');
    expect(workerSrc).toContain('"pif_weekly_cap_exceeded"');
    expect(workerSrc).toContain('"pif_pool_health_throttle"');
    expect(workerSrc).toContain("pifFront > PIF_FRONT_CAP");
  });

  it("gates run before the occurrence is inserted", () => {
    const gateIdx = workerSrc.indexOf('"pif_weekly_cap_exceeded"');
    const insertIdx = workerSrc.indexOf("insertOccurrence");
    expect(gateIdx).toBeGreaterThan(-1);
    expect(insertIdx).toBeGreaterThan(gateIdx);
  });

  it("a gated occurrence skips, advances the schedule, and notifies", () => {
    expect(workerSrc).toContain("skipPifGate");
    expect(workerSrc).toContain("next_fire_at: nextFire");
    expect(workerSrc).toContain("recurring-worker: skipped pay-it-forward occurrence at a waterfall gate");
  });

  it("the health throttle fails open to the funded-reserve gate, like POST /requests", () => {
    expect(workerSrc).toContain("continuing to the funded-reserve gate");
    // The throttle only applies under the same condition as the reserve gate.
    expect(workerSrc).toContain("if (needsPifReserve)");
  });

  it("subscription creation still enforces the per-request cap", () => {
    expect(recurringSrc).toContain('code: "pif_front_cap_exceeded"');
  });
});
