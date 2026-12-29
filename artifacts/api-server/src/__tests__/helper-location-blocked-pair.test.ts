import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import type { blockedIdsFromBlockRows as BlockedIdsFromBlockRows } from "../lib/user-blocks.js";

jest.unstable_mockModule("@workspace/db", () => ({
  db: {},
  directMessageBlocksTable: {},
}));

let blockedIdsFromBlockRows: typeof BlockedIdsFromBlockRows;
beforeAll(async () => {
  ({ blockedIdsFromBlockRows } = await import("../lib/user-blocks.js"));
});

const HELPER = 10;

describe("exact helper location blocked-pair guard", () => {
  it("bars requesters in either block direction, keeps non-blocked matched requesters", () => {
    // Requester 1 blocked the helper; the helper blocked requester 2.
    // A one-direction filter would let one of them keep receiving the
    // helper's exact lat/lng/heading after the block.
    const blocked = blockedIdsFromBlockRows(
      [
        { blocker_id: 1, blocked_id: HELPER },
        { blocker_id: HELPER, blocked_id: 2 },
        { blocker_id: 3, blocked_id: 99 },
      ],
      [1, 2, 3],
      [HELPER],
    );
    expect([...blocked].sort()).toEqual([1, 2]);
  });

  it("never returns the helper themself as a blocked target", () => {
    const blocked = blockedIdsFromBlockRows(
      [{ blocker_id: 1, blocked_id: HELPER }],
      [HELPER, 1],
      [HELPER],
    );
    expect(blocked.has(HELPER)).toBe(false);
    expect(blocked.has(1)).toBe(true);
  });

  it("route filters exact-location targets before sending and fails closed on lookup failure", () => {
    const users = readFileSync(new URL("../routes/users.ts", import.meta.url), "utf8");
    const locationRoute = users.slice(
      users.indexOf('router.patch("/users/:id/location"'),
      users.indexOf('router.patch("/users/:id/helper-mode"'),
    );
    const lookup = locationRoute.indexOf("blockedUserIdsAgainst(");
    const failClosed = locationRoute.indexOf("targets = [];");
    const send = locationRoute.indexOf("sendToUsers([target.requester_id]");
    expect(lookup).toBeGreaterThan(-1);
    expect(locationRoute).toContain(
      "targets = targets.filter((target) => !blockedRequesterIds.has(target.requester_id));",
    );
    expect(failClosed).toBeGreaterThan(lookup);
    expect(send).toBeGreaterThan(failClosed);
  });
});
