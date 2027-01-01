import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §11 item 2.6 (final follow-up): the admin
// community form no longer carries the per-county "Livable Wage Floor"
// override. Helping is never paid, so there is no guaranteed minimum
// helpers in a county "earn" for an admin to set — the form keeps the
// community name and target reserve (the pool survives as the
// documented-cost fund), and the community cards no longer advertise a
// per-county wage floor or a "global rate". This pin covers the admin
// Communities surface only: the pool engine's reads of previously
// stored values are unchanged, and the admin header/analytics rate
// stats are separate surfaces (item 2.8).
const admin = readFileSync(
  new URL("../../pages/admin.tsx", import.meta.url),
  "utf8",
);

describe("admin community form — no per-county wage floor (§11 item 2.6)", () => {
  it("does not expose the livable-wage floor field", () => {
    expect(admin).not.toContain("Livable Wage Floor");
    expect(admin).not.toContain("input-community-hourly-rate");
    expect(admin).not.toContain("form.hourly_rate");
    expect(admin).not.toContain("guaranteed minimum helpers in this county earn");
  });

  it("does not advertise a wage floor on community cards", () => {
    expect(admin).not.toContain("/hr floor");
    expect(admin).not.toContain("Global rate");
  });

  it("keeps community create/update on name and target reserve", () => {
    expect(admin).toContain("input-community-target-reserve");
    expect(admin).toContain("/api/admin/communities");
    expect(admin).toContain("target_reserve_amount");
  });
});
