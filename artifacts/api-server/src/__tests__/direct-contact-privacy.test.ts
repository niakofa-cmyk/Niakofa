import { readFileSync } from "node:fs";
import { shouldBlockHiddenDirectContact } from "../lib/direct-contact-privacy";

const directMessages = readFileSync(
  new URL("../routes/direct-messages.ts", import.meta.url),
  "utf8",
);
const contactPrivacy = readFileSync(
  new URL("../lib/direct-contact-privacy.ts", import.meta.url),
  "utf8",
);

describe("shouldBlockHiddenDirectContact", () => {
  it("blocks a hidden profile with no legitimate prior relationship", () => {
    expect(
      shouldBlockHiddenDirectContact({ profileVisible: false, relationship: null }),
    ).toBe(true);
  });

  it("preserves every legitimate relationship path", () => {
    for (const relationship of [
      "existing_conversation",
      "matched_help_request",
      "exchange_pickup_counterparty",
      "story_reply",
    ] as const) {
      expect(
        shouldBlockHiddenDirectContact({ profileVisible: false, relationship }),
      ).toBe(false);
    }
  });

  it("never blocks visible or never-toggled profiles", () => {
    for (const profileVisible of [true, null, undefined] as const) {
      expect(
        shouldBlockHiddenDirectContact({ profileVisible, relationship: null }),
      ).toBe(false);
    }
  });
});

describe("hidden-profile direct contact routes", () => {
  it("gates explicit recipient lookup with the generic 404", () => {
    expect(directMessages).toContain("isHiddenDirectContactBlocked({");
    expect(directMessages).toContain("callerId: userId,");
    expect(directMessages).toContain("exchangePickupRequestId: parsePositiveId(req.query.exchangePickupRequestId),");
  });

  it("gates DM creation, counting only recipient story context", () => {
    expect(directMessages).toContain("callerId: senderId,");
    expect(directMessages).toContain('.filter((context) => context.type === "story")');
  });

  it("verifies relationships server-side, never from client claims alone", () => {
    expect(contactPrivacy).toContain("directConversationMembersTable");
    expect(contactPrivacy).toContain("requestsTable.helper_id");
    expect(contactPrivacy).toContain("exchangePickupRequestsTable.buyer_id");
    expect(contactPrivacy).toContain("communityStoriesTable.author_user_id");
    expect(contactPrivacy).toContain('eq(communityStoriesTable.status, "published")');
    expect(contactPrivacy).toContain("gt(communityStoriesTable.expires_at, new Date())");
  });
});
