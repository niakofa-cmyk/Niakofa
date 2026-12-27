import { recurringOwnerMayFire } from "../lib/recurring-owner-gate";

const live = {
  approval_status: "approved",
  is_suspended: false,
  trust_score: 50,
  deletion_status: "active",
};

describe("recurringOwnerMayFire", () => {
  it("fires for a live approved owner", () => {
    expect(recurringOwnerMayFire(live)).toBe(true);
    expect(recurringOwnerMayFire({ ...live, trust_score: null })).toBe(true);
    expect(recurringOwnerMayFire({ ...live, is_suspended: null })).toBe(true);
  });

  it("never fires for a missing owner", () => {
    expect(recurringOwnerMayFire(null)).toBe(false);
    expect(recurringOwnerMayFire(undefined)).toBe(false);
  });

  it("blocks suspended, banned, unapproved, and pending-deletion owners", () => {
    expect(recurringOwnerMayFire({ ...live, is_suspended: true })).toBe(false);
    expect(recurringOwnerMayFire({ ...live, trust_score: -1 })).toBe(false);
    expect(recurringOwnerMayFire({ ...live, approval_status: "pending" })).toBe(false);
    expect(recurringOwnerMayFire({ ...live, approval_status: "denied" })).toBe(false);
    expect(recurringOwnerMayFire({ ...live, approval_status: null })).toBe(false);
    expect(recurringOwnerMayFire({ ...live, deletion_status: "pending_purge" })).toBe(false);
    expect(recurringOwnerMayFire({ ...live, deletion_status: null })).toBe(false);
  });
});
