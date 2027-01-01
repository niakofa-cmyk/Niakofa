import { readFileSync } from "node:fs";

const route = readFileSync(new URL("../routes/admin-communities.ts", import.meta.url), "utf8");

// §11 item 2.6 (final follow-up): the per-county livable-wage floor
// override (communities.hourly_rate) is retired from the admin community
// surface. Under the adopted free mutual-aid model helping is never paid,
// so there is no helper wage floor for an admin to set per county:
// POST/PATCH /admin/communities reject the hourly_rate key explicitly
// instead of writing a paid-model setting. The pool engine's own reads
// of any previously stored values are untouched by this slice; stored
// production values stay owner-gated.
describe("admin communities — per-county wage floor retired (§11 item 2.6)", () => {
  it("rejects the retired key with a mutual-aid explanation", () => {
    expect(route).toContain("RETIRED_COMMUNITY_WAGE_FLOOR_ERROR");
    expect(route).toContain(
      "hourly_rate is retired: under the free mutual-aid model there is no livable-wage floor or helper wage to set.",
    );
  });

  it("no longer validates or writes the wage-floor override", () => {
    expect(route).not.toContain("isValidCommunityHourlyRate");
    expect(route).not.toContain("patch.hourly_rate");
    expect(route).not.toContain("hourly_rate must be a whole number of cents");
  });

  it("keeps community create/update working without the retired key", () => {
    expect(route).toContain('router.post("/admin/communities"');
    expect(route).toContain('router.patch("/admin/communities/:id"');
    expect(route).toContain("isValidCommunityTargetReserve");
  });
});
