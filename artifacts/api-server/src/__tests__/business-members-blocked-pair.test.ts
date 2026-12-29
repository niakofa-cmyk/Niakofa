import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

/**
 * Blocked-pair business membership guard. Blocks are account-wide, but the
 * business member list exposed a blocked counterpart's name/avatar (and, to
 * owners, email + spending cap), an owner could invite a user who had
 * blocked them by email — surfacing that user in the member list — and a
 * pending invite stayed acceptable after either side blocked the other.
 */
describe("blocked-pair business members", () => {
  it("hides blocked members from the member list, own row exempt", async () => {
    const src = await fs.readFile(new URL("../routes/businesses.ts", import.meta.url), "utf8");
    const list = src.slice(
      src.indexOf('router.get("/businesses/:id/members"'),
      src.indexOf('router.post("/businesses/:id/members"'),
    );
    expect(list).toContain("blockedAuthorExclusion(userId, businessMembersTable.user_id)");
  });

  it("bars inviting a blocked counterpart with the generic unknown-email 404", async () => {
    const src = await fs.readFile(new URL("../routes/businesses.ts", import.meta.url), "utf8");
    const invite = src.slice(
      src.indexOf('router.post("/businesses/:id/members"'),
      src.indexOf('router.delete("/businesses/:id/members/:memberId"'),
    );
    expect(invite).toContain("isBlockedBetween(userId, invitee.id)");
    // Check runs before the membership row is written.
    expect(invite.indexOf("isBlockedBetween")).toBeLessThan(invite.indexOf(".insert(businessMembersTable)"));
    expect(invite).toContain('return res.status(404).json({ error: "No user found with that email." });');
  });

  it("bars accepting an invite when blocked with an active owner", async () => {
    const src = await fs.readFile(new URL("../routes/businesses.ts", import.meta.url), "utf8");
    const accept = src.slice(
      src.indexOf('router.post("/businesses/:id/members/:memberId/accept"'),
      src.indexOf('router.get("/businesses/:id/requests"'),
    );
    expect(accept).toContain('eq(businessMembersTable.role, "owner")');
    expect(accept).toContain("blockedUserIdsAgainst(");
    // Check runs before the membership is activated.
    expect(accept.indexOf("blockedUserIdsAgainst")).toBeLessThan(accept.indexOf('.set({ status: "active"'));
    expect(accept).toContain('return res.status(404).json({ error: "No pending invite found." });');
  });
});
