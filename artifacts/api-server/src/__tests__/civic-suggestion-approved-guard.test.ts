import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const civicPath = new URL("../routes/civic.ts", import.meta.url);

// POST /civic/suggestions writes into the admin review queue. It mounted
// requireAuth only with unbounded text fields, so a pending/denied account
// could spam the queue with arbitrarily large rows even though the only
// frontend caller is the approved gov-sponsor settings-change form.
describe("civic suggestion approved-account guard", () => {
  it("requires an approved account to submit a suggestion", async () => {
    const src = await fs.readFile(civicPath, "utf8");
    expect(src).toMatch(
      /router\.post\("\/civic\/suggestions", requireAuth, requireApproved, generalApiLimiter,/,
    );
  });

  it("type-checks and length-bounds every suggestion field", async () => {
    const src = await fs.readFile(civicPath, "utf8");
    expect(src).toContain("CIVIC_SUGGESTION_LIMITS");
    expect(src).toMatch(/typeof value !== "string"/);
    expect(src).toMatch(/trimmed\.length > limit/);
  });
});
