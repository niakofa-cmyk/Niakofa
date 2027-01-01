import { readFileSync } from "node:fs";

const route = readFileSync(new URL("../routes/admin-analytics.ts", import.meta.url), "utf8");

// §11 item 2.6 remainder (final slice): the admin pool-settings surface no
// longer carries the guaranteed-minimum wage floors. Under the adopted
// free mutual-aid model helping is never paid, so there is no helper wage
// or guaranteed minimum for an admin to set: GET /admin/pool-settings
// returns only the pool on/off flag, and PATCH rejects the retired keys
// explicitly instead of writing a paid-model setting. The pool engine's
// own reads of any previously stored values are untouched by this slice;
// stored production values stay owner-gated.
describe("admin pool settings — guaranteed-minimum surface retired (§11 item 2.6)", () => {
  it("no longer validates or writes the retired wage-floor keys", () => {
    expect(route).not.toContain("isValidPoolMinimumHourlyRate");
    expect(route).not.toContain("isValidPoolGuaranteedMinimum");
    expect(route).not.toContain("wage floors");
  });

  it("rejects the retired keys with a mutual-aid explanation", () => {
    expect(route).toContain("RETIRED_POOL_WAGE_SETTING_KEYS");
    expect(route).toContain("is retired: under the free mutual-aid model there is no guaranteed minimum or helper wage to set.");
  });

  it("keeps the pool on/off flag as the only pool setting", () => {
    expect(route).toContain('router.get("/admin/pool-settings"');
    expect(route).toContain('router.patch("/admin/pool-settings"');
    expect(route).toContain('pool_enabled: map["pool_enabled"] !== "false"');
    expect(route).not.toContain("pool_minimum_hourly_rate: Number.isFinite");
    expect(route).not.toContain("pool_guaranteed_minimum: Number.isFinite");
  });
});
