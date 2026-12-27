import { moderateRequestText, isHeldRequestModeration } from "../lib/post-moderation";

describe("request moderation hold", () => {
  it("holds illegal-service requests", () => {
    const r = moderateRequestText("Need help", "please buy me drugs tonight");
    expect(r.status).toBe("pending");
    expect(r.hold).toBe(true);
  });

  it("soft-flags spam/caps without holding", () => {
    expect(moderateRequestText("Groceries", "call me 555-123-4567").hold).toBeFalsy();
    expect(moderateRequestText("PLEASE HELP ME MOVE MY COUCH TODAY", "").hold).toBeFalsy();
  });

  it("approves ordinary requests", () => {
    expect(moderateRequestText("Help moving a couch", "Saturday morning, two people"))
      .toEqual({ status: "approved", reason: null });
  });

  it("treats held and legacy severe-pending rows as held", () => {
    expect(isHeldRequestModeration({ moderation_status: "held", moderation_reason: "x" })).toBe(true);
    expect(isHeldRequestModeration({ moderation_status: "pending", moderation_reason: "possible illegal service request" })).toBe(true);
    expect(isHeldRequestModeration({ moderation_status: "pending", moderation_reason: "matched blocked content pattern" })).toBe(true);
    expect(isHeldRequestModeration({ moderation_status: "pending", moderation_reason: "excessive capitalization" })).toBe(false);
    expect(isHeldRequestModeration({ moderation_status: "approved", moderation_reason: null })).toBe(false);
  });
});
