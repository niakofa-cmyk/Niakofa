import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

/**
 * Pre-pilot hardening §3 verify-first (audit-lane correction 2027-01-01):
 * block creation was verified present at the live SHA (POST
 * /messages/direct/users/:id/block inserts into direct_message_blocks;
 * DELETE unblocks; GET /messages/direct/blocked-users lists the caller's
 * blocks) — the audit's "missing route" finding was a false negative.
 * The genuinely missing half was the helper-profile Report path: the
 * button showed a "Report submitted" success toast without any API
 * call, and POST /reports inserted a user target unchecked. A user
 * report must now target a real user, and a second report from the
 * same reporter on the same user is a 409 — mirroring the Moment and
 * request rules that already existed in POST /reports.
 */
describe("user report target validation (hardening §3 verify-first)", () => {
  it("validates the user target before inserting the report", async () => {
    const routes = await fs.readFile(new URL("../routes/reports.ts", import.meta.url), "utf8");
    const post = routes.slice(
      routes.indexOf('router.post("/reports"'),
      routes.indexOf('router.get("/reports"'),
    );
    expect(post).toContain("if (reported_user_id) {");
    expect(post).toContain("eq(usersTable.id, reported_user_id)");
    expect(post).toContain('return res.status(404).json({ error: "User not found." })');
    expect(post).toContain("eq(reportsTable.reported_user_id, reported_user_id)");
    expect(post).toContain('return res.status(409).json({ error: "You have already reported this user." })');
    // The target checks run before the insert.
    expect(post.indexOf("if (reported_user_id) {")).toBeLessThan(post.indexOf(".insert(reportsTable)"));
  });

  it("pins the verified block route, insert, and unblock path", async () => {
    const routes = await fs.readFile(new URL("../routes/direct-messages.ts", import.meta.url), "utf8");
    expect(routes).toContain('router.post("/messages/direct/users/:id/block"');
    expect(routes).toContain("db.insert(directMessageBlocksTable).values({ blocker_id: blockerId, blocked_id: blockedId }).onConflictDoNothing()");
    expect(routes).toContain('router.delete("/messages/direct/users/:id/block"');
    expect(routes).toContain('router.get("/messages/direct/blocked-users"');
  });
});
