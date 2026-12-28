import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const businessesPath = new URL("../routes/businesses.ts", import.meta.url);

// Business approval is separate from account approval: an approved business
// kept giving its owner/staff full powers (member emails, invites/removals,
// spending caps, approving staff requests live to helpers) even when their
// own account was pending or denied, because these routes mounted
// requireAuth only. Submitting an application and polling /businesses/mine
// stay open to pending accounts, like /users/me.
describe("business approved-account guard", () => {
  it("requires an approved account for membership/owner powers", async () => {
    const src = await fs.readFile(businessesPath, "utf8");
    const guarded = [
      /router\.get\("\/businesses\/:id", requireAuth, requireApproved,/,
      /router\.patch\("\/businesses\/:id", requireAuth, requireApproved,/,
      /router\.get\("\/businesses\/:id\/members", requireAuth, requireApproved,/,
      /router\.post\("\/businesses\/:id\/members", requireAuth, requireApproved,/,
      /router\.delete\("\/businesses\/:id\/members\/:memberId", requireAuth, requireApproved,/,
      /router\.post\("\/businesses\/:id\/members\/:memberId\/accept", requireAuth, requireApproved,/,
      /router\.get\("\/businesses\/:id\/requests", requireAuth, requireApproved,/,
      /router\.get\("\/businesses\/:id\/pending-requests", requireAuth, requireApproved,/,
      /router\.patch\("\/businesses\/:id\/requests\/:requestId\/approve", requireAuth, requireApproved,/,
      /router\.patch\("\/businesses\/:id\/members\/:memberId\/cap", requireAuth, requireApproved,/,
    ];
    for (const pattern of guarded) {
      expect(src).toMatch(pattern);
    }
  });

  it("keeps application submission and status polling open to pending accounts", async () => {
    const src = await fs.readFile(businessesPath, "utf8");
    expect(src).toMatch(/router\.post\("\/businesses", requireAuth, generalApiLimiter,/);
    expect(src).toMatch(/router\.get\("\/businesses\/mine", requireAuth, generalApiLimiter,/);
  });
});
