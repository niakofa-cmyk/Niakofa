import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import { approvalStatusRevokesSession } from "../lib/account-approval-revocation";

/**
 * Approval-denial session revocation contract: suspend/ban/password
 * change/logout/deletion all bump token_version and drop sockets, but
 * PATCH /admin/accounts/:id/approval flipped approval_status only, so a
 * denied account kept every requireAuth-only route until its 30-day
 * token expired (requireAuth lets non-approved accounts through so
 * pending accounts can poll for the decision). Denial now revokes in
 * the same action; pending and approved do not.
 */
describe("approvalStatusRevokesSession", () => {
  it("revokes on denial only", () => {
    expect(approvalStatusRevokesSession("denied")).toBe(true);
  });

  it("does not revoke on approval or a return to pending", () => {
    expect(approvalStatusRevokesSession("approved")).toBe(false);
    expect(approvalStatusRevokesSession("pending")).toBe(false);
  });

  it("fails closed to no-revoke on unknown or missing statuses", () => {
    expect(approvalStatusRevokesSession("rejected")).toBe(false);
    expect(approvalStatusRevokesSession("")).toBe(false);
    expect(approvalStatusRevokesSession(null)).toBe(false);
    expect(approvalStatusRevokesSession(undefined)).toBe(false);
  });
});

describe("approval route wiring", () => {
  it("bumps token_version and forces helper mode off when the decision revokes", async () => {
    const route = await fs.readFile(new URL("../routes/admin-analytics.ts", import.meta.url), "utf8");
    expect(route).toContain("approvalStatusRevokesSession(status)");
    expect(route).toContain("token_version: sql`${usersTable.token_version} + 1`");
    expect(route).toContain("helper_mode_active: false");
  });

  it("disconnects the denied user's sockets after the decision push", async () => {
    const route = await fs.readFile(new URL("../routes/admin-analytics.ts", import.meta.url), "utf8");
    const pushIdx = route.indexOf("account_approval_decided");
    const disconnectIdx = route.indexOf('disconnectUserSockets(userId, "Account not approved")');
    expect(pushIdx).toBeGreaterThan(-1);
    expect(disconnectIdx).toBeGreaterThan(pushIdx);
    expect(route).toContain('broadcast({ type: "helper_offline", payload: { id: userId } })');
  });
});
