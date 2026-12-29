import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import type { blockedIdsPerCounterpartFromRows as BlockedIdsPerCounterpartFromRows } from "../lib/user-blocks.js";

jest.unstable_mockModule("@workspace/db", () => ({
  db: {},
  directMessageBlocksTable: {},
}));

let blockedIdsPerCounterpartFromRows: typeof BlockedIdsPerCounterpartFromRows;
beforeAll(async () => {
  ({ blockedIdsPerCounterpartFromRows } = await import("../lib/user-blocks.js"));
});

/**
 * Blocked-pair leaderboard broadcast guard. GET /leaderboard filters the
 * shared ranking per viewer, but broadcastLeaderboardUpdate and the admin
 * recalculate sent ONE shared leaderboard_update frame to every socket —
 * a blocked counterpart's name/avatar/city/id (and tier-change banner)
 * still arrived live. Delivery is now per recipient with that recipient's
 * blocked entries removed, grouped by blockedIdsPerCounterpartFromRows.
 */
describe("blocked-pair leaderboard broadcast", () => {
  it("groups blocked entries per recipient in either block direction", () => {
    // Entry 10 blocked recipient 1; recipient 2 blocked entry 11.
    // A union filter would hide both entries from everyone; a
    // one-direction filter would leak one pair.
    const perRecipient = blockedIdsPerCounterpartFromRows(
      [
        { blocker_id: 10, blocked_id: 1 },
        { blocker_id: 2, blocked_id: 11 },
        { blocker_id: 3, blocked_id: 99 },
      ],
      [10, 11, 12],
      [1, 2, 3],
    );
    expect([...(perRecipient.get(1) ?? [])]).toEqual([10]);
    expect([...(perRecipient.get(2) ?? [])]).toEqual([11]);
    expect([...(perRecipient.get(3) ?? [])]).toEqual([]);
  });

  it("never hides a recipient's own entry from themself", () => {
    const perRecipient = blockedIdsPerCounterpartFromRows(
      [{ blocker_id: 1, blocked_id: 10 }],
      [10, 1],
      [1],
    );
    expect(perRecipient.get(1)?.has(1)).toBe(false);
    expect(perRecipient.get(1)?.has(10)).toBe(true);
  });

  it("route delivers per recipient, filtered, and fails closed", () => {
    const src = readFileSync(new URL("../routes/leaderboard.ts", import.meta.url), "utf8");
    expect(src).toContain("blockedUserIdsPerCounterpart(entryIds, recipientIds)");
    expect(src).toContain("entries.filter((entry) => !blockedIds.has(entry.id))");
    expect(src).toContain("sendToUser(recipientId, {");
    // Tier-change identity is suppressed for a blocked recipient too.
    expect(src).toContain("tier_change: blockedIds.has(changedUserId) ? null : tierChange");
    expect(src).toContain("changed_user_id: blockedIds.has(changedUserId) ? 0 : publicChangedId");
    // Lookup failure withholds the update instead of broadcasting it raw.
    const helper = src.slice(
      src.indexOf("async function deliverLeaderboardUpdate"),
      src.indexOf("// ── Broadcast helper"),
    );
    expect(helper).toContain("realtime update withheld");
    expect(helper.indexOf("catch (err)")).toBeLessThan(helper.indexOf("sendToUser(recipientId"));
    // No shared-frame broadcast of the ranking remains in this route.
    expect(src).not.toContain("broadcastToAuthenticated({");
  });
});
