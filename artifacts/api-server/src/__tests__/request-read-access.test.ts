import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import { canReadRequestDetail, requestListScope } from "../lib/request-read-access";

const approved = { approval_status: "approved", is_suspended: false, trust_score: 50, deletion_status: "active" };
const pending = { ...approved, approval_status: "pending" };
const denied = { ...approved, approval_status: "denied" };
const suspended = { ...approved, is_suspended: true };
const banned = { ...approved, trust_score: -1 };
const deleting = { ...approved, deletion_status: "pending_deletion" };

describe("request read access", () => {
  it("scopes the list to participants for non-approved callers", () => {
    expect(requestListScope(approved, false)).toBe("discovery");
    for (const caller of [pending, denied, suspended, banned, deleting, null, undefined]) {
      expect(requestListScope(caller, false)).toBe("participant-only");
    }
    expect(requestListScope(pending, true)).toBe("admin");
  });

  it("allows detail reads for participants and admins regardless of standing", () => {
    expect(canReadRequestDetail({ caller: denied, isParticipant: true, isAdmin: false })).toBe(true);
    expect(canReadRequestDetail({ caller: pending, isParticipant: false, isAdmin: true })).toBe(true);
    expect(canReadRequestDetail({ caller: approved, isParticipant: false, isAdmin: false })).toBe(true);
    for (const caller of [pending, denied, suspended, banned, deleting, null]) {
      expect(canReadRequestDetail({ caller, isParticipant: false, isAdmin: false })).toBe(false);
    }
  });

  it("wires both reads through the standing check", async () => {
    const src = await fs.readFile(new URL("../routes/requests.ts", import.meta.url), "utf8");
    expect(src).toMatch(/requestListScope\(callerRow, callerIsAdmin\)/);
    expect(src).toMatch(/canReadRequestDetail\(\{/);
  });
});
