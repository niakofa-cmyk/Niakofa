import { describe, expect, it } from "@jest/globals";
import * as fs from "node:fs";
import { helpChainLeaveRemovedMembership } from "../lib/help-chain-leave.js";

/**
 * Help-chain leave contract: the help_chain_left realtime frame notifies a
 * request's participants that a co-helper left. It must fire only when the
 * leave call actually removed a membership row — previously the route
 * broadcast unconditionally after a delete that could match nothing, so
 * any approved account could spam false leave frames to the participants
 * of arbitrary requests without ever joining their chains.
 */
describe("helpChainLeaveRemovedMembership", () => {
  it("treats a removed row as a real leave", () => {
    expect(helpChainLeaveRemovedMembership([{ id: 7 }])).toBe(true);
    expect(helpChainLeaveRemovedMembership([{ id: 7 }, { id: 8 }])).toBe(true);
  });

  it("treats an empty delete as no leave (never joined, or already left)", () => {
    expect(helpChainLeaveRemovedMembership([])).toBe(false);
  });

  it("treats malformed results as no leave", () => {
    expect(helpChainLeaveRemovedMembership(null)).toBe(false);
    expect(helpChainLeaveRemovedMembership(undefined)).toBe(false);
    expect(helpChainLeaveRemovedMembership({ rows: [{ id: 7 }] })).toBe(false);
    expect(helpChainLeaveRemovedMembership(1)).toBe(false);
  });
});

describe("help chain leave route wiring", () => {
  const src = fs.readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");
  const leave = src.slice(
    src.indexOf('"/requests/:id/helpers/leave"'),
    src.indexOf("Admin: Pledge write-off"),
  );

  it("captures the deleted membership rows", () => {
    expect(leave).toContain("helpChainLeaveRemovedMembership");
    expect(leave).toContain(".returning({ id: requestHelpersTable.id })");
  });

  it("sends help_chain_left only inside the actual-removal branch", () => {
    expect(leave).toContain("if (wasMember)");
    expect(leave.indexOf("if (wasMember)")).toBeLessThan(leave.indexOf('"help_chain_left"'));
    expect(leave.match(/type: "help_chain_left"/g)).toHaveLength(1);
  });

  it("keeps the leave idempotent for non-members", () => {
    expect(leave).toContain("was_member: wasMember");
  });
});
