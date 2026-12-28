import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const neighborhoodsPath = new URL("../routes/community-neighborhoods.ts", import.meta.url);

// GET /community/neighborhoods mounted requireAuth only with no rate limit,
// yet a cache miss for an arbitrary city triggers a Nia generation call and
// inserts generated neighborhood rows — a pending/denied account could drive
// generation cost and pollute the catalog with unbounded distinct cities.
// It feeds Spiral discovery, which already requires an approved account.
describe("community neighborhoods approved-account guard", () => {
  it("requires an approved, rate-limited account for neighborhood discovery", async () => {
    const src = await fs.readFile(neighborhoodsPath, "utf8");
    expect(src).toMatch(
      /router\.get\("\/community\/neighborhoods", requireAuth, requireApproved, generalApiLimiter,/,
    );
    expect(src).not.toMatch(/router\.get\("\/community\/neighborhoods", requireAuth, async/);
  });
});
