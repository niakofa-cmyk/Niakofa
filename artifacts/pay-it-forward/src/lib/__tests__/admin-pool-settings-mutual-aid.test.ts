import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §11 item 2.6 remainder (final slice): the admin
// Settings tab no longer carries the guaranteed-minimum wage-floor
// settings. Helping is never paid, so there is no "Minimum Hourly Rate"
// or "Flat Guaranteed Minimum" for an admin to set — the tab keeps only
// the Community Pool on/off toggle (the pool survives as the
// documented-cost fund) and states the cost-fund rule where the wage
// floors used to be. This pin covers the admin Settings surface only:
// the per-county livable-wage override on the community form is a
// separate surface, and the pool engine's reads of previously stored
// values are unchanged.
const admin = readFileSync(
  new URL("../../pages/admin.tsx", import.meta.url),
  "utf8",
);

describe("admin pool settings — no wage floors (§11 item 2.6)", () => {
  it("does not expose the guaranteed-minimum settings", () => {
    expect(admin).not.toContain("pool_minimum_hourly_rate");
    expect(admin).not.toContain("pool_guaranteed_minimum");
    expect(admin).not.toContain("Helper Wage Floors");
    expect(admin).not.toContain("Minimum Hourly Rate");
    expect(admin).not.toContain("Flat Guaranteed Minimum");
  });

  it("does not promise helpers will be paid from the pool toggle", () => {
    expect(admin).not.toContain("helpers will be paid");
    expect(admin).not.toContain("pay guaranteed minimums");
  });

  it("keeps the pool toggle and states the cost-fund rule", () => {
    expect(admin).toContain("/api/admin/pool-settings");
    expect(admin).toContain("pool_enabled");
    expect(admin).toContain("Helping on Niakofa is free mutual aid");
    expect(admin).toContain("Pool is ACTIVE — cost coverage on");
  });
});
