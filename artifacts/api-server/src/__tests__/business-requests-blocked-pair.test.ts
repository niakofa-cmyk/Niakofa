import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import type {
  blockedIdsFromBlockRows as BlockedIdsFromBlockRows,
  filterOutBlockedRows as FilterOutBlockedRows,
} from "../lib/user-blocks.js";

jest.unstable_mockModule("@workspace/db", () => ({
  db: {},
  directMessageBlocksTable: {},
}));

let blockedIdsFromBlockRows: typeof BlockedIdsFromBlockRows;
let filterOutBlockedRows: typeof FilterOutBlockedRows;
beforeAll(async () => {
  ({ blockedIdsFromBlockRows, filterOutBlockedRows } = await import("../lib/user-blocks.js"));
});

const CALLER = 1;

/**
 * Blocked-pair business request guard. GET /businesses/:id/requests and
 * /pending-requests returned every row's requester id/name/title/amount to
 * any member/owner, and the owner approve/reject PATCH acted on a blocked
 * requester's post (approve also pushes its title to them). Blocks are
 * account-wide: both list surfaces now drop the caller's blocked pairs in
 * either direction, and approve/reject answers a blocked pair with the
 * generic "not found" before any update or push.
 */
describe("blocked-pair business requests", () => {
  const rows = [
    { id: 100, requester_id: 10, title: "Blocked by caller", requester_name: "Ten" },
    { id: 101, requester_id: 11, title: "Blocked the caller", requester_name: "Eleven" },
    { id: 102, requester_id: 12, title: "No block", requester_name: "Twelve" },
    { id: 103, requester_id: CALLER, title: "Caller's own post", requester_name: "Caller" },
  ];
  // Requester 10 was blocked by the caller; requester 11 blocked the caller.
  const blockRows = [
    { blocker_id: CALLER, blocked_id: 10 },
    { blocker_id: 11, blocked_id: CALLER },
    { blocker_id: 12, blocked_id: 99 },
  ];

  it("drops rows from blocked pairs in both directions, keeps unblocked and own rows", () => {
    const blockedIds = blockedIdsFromBlockRows(
      blockRows,
      rows.map((row) => row.requester_id),
      [CALLER],
    );
    expect([...blockedIds].sort((a, b) => a - b)).toEqual([10, 11]);
    const visible = filterOutBlockedRows(rows, (row) => row.requester_id, blockedIds);
    expect(visible.map((row) => row.id)).toEqual([102, 103]);
  });

  it("keeps rows with no requester identity", () => {
    const visible = filterOutBlockedRows(
      [{ id: 104, requester_id: null }],
      (row: { requester_id: number | null }) => row.requester_id,
      new Set([10, 11]),
    );
    expect(visible.map((row) => row.id)).toEqual([104]);
  });

  it("both list routes filter rows per caller through the shared helper", () => {
    const src = readFileSync(new URL("../routes/businesses.ts", import.meta.url), "utf8");
    const dashboard = src.slice(
      src.indexOf('router.get("/businesses/:id/requests"'),
      src.indexOf('router.get("/businesses/:id/pending-requests"'),
    );
    const pending = src.slice(
      src.indexOf('router.get("/businesses/:id/pending-requests"'),
      src.indexOf('router.patch("/businesses/:id/requests/:requestId/approve"'),
    );
    expect(dashboard).toContain("visibleBusinessRequestRows(rows, callerId)");
    expect(pending).toContain("visibleBusinessRequestRows(rows, callerId)");
    // The helper resolves blocked ids against the caller and throws on
    // lookup failure (no catch swallows it), so routes fail closed.
    const helper = src.slice(
      src.indexOf("async function visibleBusinessRequestRows"),
      src.indexOf('router.get("/businesses/:id/requests"'),
    );
    expect(helper).toContain("blockedUserIdsAgainst(");
    expect(helper).toContain("filterOutBlockedRows(rows, (row) => row.requester_id, blockedIds)");
    expect(helper).not.toContain("catch");
  });

  it("approve/reject bars a blocked pair with the generic 404 before any update or push", () => {
    const src = readFileSync(new URL("../routes/businesses.ts", import.meta.url), "utf8");
    const route = src.slice(
      src.indexOf('router.patch("/businesses/:id/requests/:requestId/approve"'),
      src.indexOf('router.patch("/businesses/:id/members/:memberId/cap"'),
    );
    const check = route.indexOf("isBlockedBetween(callerId, request.requester_id)");
    expect(check).toBeGreaterThan(-1);
    expect(route.slice(check)).toContain('return res.status(404).json({ error: "Pending request not found." });');
    // Check runs before the reject update, the approve update, and the push.
    expect(check).toBeLessThan(route.indexOf('action === "reject"'));
    expect(check).toBeLessThan(route.indexOf("sendPushToUser(request.requester_id"));
  });
});
