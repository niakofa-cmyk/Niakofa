import {
  canViewModeratedContent,
  isHeldRequestModeration,
  moderatePostText,
  moderateRequestText,
  moderationStorage,
} from "../lib/post-moderation";

describe("content moderation decisions", () => {
  it("blocks explicit illegal-service requests before persistence", () => {
    const r = moderateRequestText("Need help", "please buy me drugs tonight");
    expect(r.decision).toBe("blocked");
    expect(r.status).toBe("pending");
    expect(r.blocked).toBe(true);
    expect(r.hold).toBe(false);
    expect(moderatePostText("Please make a fake passport for me").decision).toBe("blocked");
  });

  it("holds credible safety, fraud, and harassment signals", () => {
    expect(moderateRequestText("Need help", "I will hurt you tonight").decision).toBe("held");
    expect(moderatePostText("I will hurt you tonight").decision).toBe("held");
    expect(moderatePostText("Go back to your country").decision).toBe("held");
    expect(moderatePostText("send me your password").decision).toBe("held");
  });

  it("publishes soft flags with a durable review reason", () => {
    const phone = moderateRequestText("Groceries", "call me 555-123-4567");
    const caps = moderateRequestText("PLEASE HELP ME MOVE MY COUCH TODAY", "");
    expect(phone.decision).toBe("live_flagged");
    expect(caps.decision).toBe("live_flagged");
    expect(moderatePostText("https://example.invalid/moments-runtime-review").decision).toBe("live_flagged");
    expect(moderationStorage(phone)).toEqual({
      moderation_status: "approved",
      moderation_reason: "matched spam heuristic",
    });
  });

  it("publishes normal requests immediately", () => {
    expect(moderateRequestText("Help moving a couch", "Saturday morning, two people").decision).toBe("live");
    expect(moderatePostText("Thanks for helping the neighborhood").decision).toBe("live");
  });

  it("stores holds privately and never persists blocked text", () => {
    expect(moderationStorage(moderatePostText("I will hurt you tonight"))).toEqual({
      moderation_status: "held",
      moderation_reason: "matched credible safety or fraud signal",
    });
    expect(() => moderationStorage(moderatePostText("Please make a fake passport for me"))).toThrow(
      "Blocked content cannot be persisted.",
    );
  });

  it("keeps held content visible only to its author and admins", () => {
    const held = { moderationStatus: "held", authorUserId: 10 };
    expect(canViewModeratedContent({ ...held, viewerUserId: 10, isAdmin: false })).toBe(true);
    expect(canViewModeratedContent({ ...held, viewerUserId: 11, isAdmin: false })).toBe(false);
    expect(canViewModeratedContent({ ...held, viewerUserId: null, isAdmin: false })).toBe(false);
    expect(canViewModeratedContent({ ...held, viewerUserId: 11, isAdmin: true })).toBe(true);
    expect(canViewModeratedContent({ moderationStatus: "approved", authorUserId: 10, viewerUserId: 11, isAdmin: false })).toBe(true);
  });

  it("treats held and legacy severe-pending requests as private", () => {
    expect(isHeldRequestModeration({ moderation_status: "held", moderation_reason: "x" })).toBe(true);
    expect(isHeldRequestModeration({ moderation_status: "pending", moderation_reason: "possible illegal service request" })).toBe(true);
    expect(isHeldRequestModeration({ moderation_status: "pending", moderation_reason: "matched blocked content pattern" })).toBe(true);
    expect(isHeldRequestModeration({ moderation_status: "pending", moderation_reason: "excessive capitalization" })).toBe(false);
    expect(isHeldRequestModeration({ moderation_status: "approved", moderation_reason: null })).toBe(false);
  });
});
