import { shouldHideHelperProfile } from "../lib/profile-visibility";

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
