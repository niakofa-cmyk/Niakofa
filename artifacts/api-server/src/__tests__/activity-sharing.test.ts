import { shouldHideCompletedActivity } from "../lib/activity-sharing";

const base = {
  helperId: 42,
  callerId: 7,
  callerIsAdmin: false,
  status: "completed" as string | undefined,
  activitySharing: false as boolean | null | undefined,
};

describe("shouldHideCompletedActivity", () => {
  it("hides another helper's completed activity when sharing is off", () => {
    expect(shouldHideCompletedActivity(base)).toBe(true);
  });

  it("shows activity when sharing is on or never set", () => {
    expect(shouldHideCompletedActivity({ ...base, activitySharing: true })).toBe(false);
    expect(shouldHideCompletedActivity({ ...base, activitySharing: null })).toBe(false);
    expect(shouldHideCompletedActivity({ ...base, activitySharing: undefined })).toBe(false);
  });

  it("never hides the helper's own history or an admin's view", () => {
    expect(shouldHideCompletedActivity({ ...base, callerId: 42 })).toBe(false);
    expect(shouldHideCompletedActivity({ ...base, callerIsAdmin: true })).toBe(false);
  });

  it("only governs completed activity, not active coordination or browse", () => {
    expect(shouldHideCompletedActivity({ ...base, status: "claimed" })).toBe(false);
    expect(shouldHideCompletedActivity({ ...base, status: undefined })).toBe(false);
    expect(shouldHideCompletedActivity({ ...base, helperId: null })).toBe(false);
  });
});
