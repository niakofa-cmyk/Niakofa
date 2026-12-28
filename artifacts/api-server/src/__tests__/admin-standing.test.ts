import { describe, expect, it } from "@jest/globals";
import { isActiveApprovedAdmin } from "../lib/admin-standing";

const activeAdmin = {
  is_admin: true,
  approval_status: "approved",
  is_suspended: false,
  trust_score: 50,
  deletion_status: "active",
};

describe("isActiveApprovedAdmin", () => {
  it("accepts an approved admin in good standing", () => {
    expect(isActiveApprovedAdmin(activeAdmin)).toBe(true);
    expect(isActiveApprovedAdmin({ ...activeAdmin, trust_score: null })).toBe(true);
  });

  it("rejects pending/denied admins (is_admin alone is not admin power)", () => {
    expect(isActiveApprovedAdmin({ ...activeAdmin, approval_status: "pending" })).toBe(false);
    expect(isActiveApprovedAdmin({ ...activeAdmin, approval_status: "denied" })).toBe(false);
    expect(isActiveApprovedAdmin({ ...activeAdmin, approval_status: null })).toBe(false);
  });

  it("rejects suspended, banned, and pending-deletion admins", () => {
    expect(isActiveApprovedAdmin({ ...activeAdmin, is_suspended: true })).toBe(false);
    expect(isActiveApprovedAdmin({ ...activeAdmin, trust_score: -1 })).toBe(false);
    expect(isActiveApprovedAdmin({ ...activeAdmin, deletion_status: "pending" })).toBe(false);
  });

  it("rejects non-admins and missing rows", () => {
    expect(isActiveApprovedAdmin({ ...activeAdmin, is_admin: false })).toBe(false);
    expect(isActiveApprovedAdmin(null)).toBe(false);
    expect(isActiveApprovedAdmin(undefined)).toBe(false);
    expect(isActiveApprovedAdmin({ is_admin: true })).toBe(false);
  });
});
