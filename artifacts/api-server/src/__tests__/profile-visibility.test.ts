import { shouldHideHelperProfile, shouldHideProfileLookup } from "../lib/profile-visibility";

const base = {
  helperId: 42,
  callerId: 7 as number | undefined,
  callerIsAdmin: false,
  profileVisible: false as boolean | null | undefined,
};

describe("shouldHideHelperProfile", () => {
  it("hides another helper's profile when discoverability is off", () => {
    expect(shouldHideHelperProfile(base)).toBe(true);
    expect(shouldHideHelperProfile({ ...base, callerId: undefined })).toBe(true);
  });

  it("shows the profile when discoverability is on or never set", () => {
    expect(shouldHideHelperProfile({ ...base, profileVisible: true })).toBe(false);
    expect(shouldHideHelperProfile({ ...base, profileVisible: null })).toBe(false);
    expect(shouldHideHelperProfile({ ...base, profileVisible: undefined })).toBe(false);
  });

  it("never hides the helper's own profile or an admin's view", () => {
    expect(shouldHideHelperProfile({ ...base, callerId: 42 })).toBe(false);
    expect(shouldHideHelperProfile({ ...base, callerIsAdmin: true })).toBe(false);
  });
});

describe("shouldHideProfileLookup", () => {
  const live = {
    id: 42,
    approval_status: "approved" as string | null,
    is_suspended: false,
    deletion_status: "active" as string | null,
  };
  const lookup = {
    target: live,
    callerId: 7 as number | undefined,
    callerIsAdmin: false,
    profileVisible: true as boolean | null | undefined,
  };

  it("resolves a live approved member, and the owner always", () => {
    expect(shouldHideProfileLookup(lookup)).toBe(false);
    expect(shouldHideProfileLookup({ ...lookup, callerId: 42 })).toBe(false);
    expect(shouldHideProfileLookup({
      ...lookup,
      callerId: 42,
      target: { ...live, approval_status: "pending", is_suspended: true, deletion_status: "pending_purge" },
      profileVisible: false,
    })).toBe(false);
  });

  it("hides pending/denied, suspended, and pending-deletion accounts, even from admins", () => {
    for (const target of [
      { ...live, approval_status: "pending" },
      { ...live, approval_status: "denied" },
      { ...live, approval_status: null },
      { ...live, is_suspended: true },
      { ...live, deletion_status: "pending_purge" },
      { ...live, deletion_status: null },
    ]) {
      expect(shouldHideProfileLookup({ ...lookup, target })).toBe(true);
      expect(shouldHideProfileLookup({ ...lookup, target, callerIsAdmin: true })).toBe(true);
    }
  });

  it("hides other members from pending/denied/suspended/banned callers, self still resolves", () => {
    const approvedCaller = { approval_status: "approved", is_suspended: false, trust_score: 50, deletion_status: "active" };
    expect(shouldHideProfileLookup({ ...lookup, callerStanding: approvedCaller })).toBe(false);
    for (const callerStanding of [
      { ...approvedCaller, approval_status: "pending" },
      { ...approvedCaller, approval_status: "denied" },
      { ...approvedCaller, is_suspended: true },
      { ...approvedCaller, trust_score: -1 },
      { ...approvedCaller, deletion_status: "pending_purge" },
      null,
    ]) {
      expect(shouldHideProfileLookup({ ...lookup, callerStanding })).toBe(true);
      expect(shouldHideProfileLookup({ ...lookup, callerId: 42, callerStanding })).toBe(false);
    }
  });

  it("admins bypass only the discoverability toggle", () => {
    expect(shouldHideProfileLookup({ ...lookup, profileVisible: false })).toBe(true);
    expect(shouldHideProfileLookup({ ...lookup, profileVisible: false, callerIsAdmin: true })).toBe(false);
    expect(shouldHideProfileLookup({ ...lookup, profileVisible: null })).toBe(false);
  });
});
