import {
  selectCommunityActivityRecipients,
  communityActivityBody,
  COMMUNITY_ACTIVITY_MAX_RECIPIENTS,
} from "../lib/community-activity";

describe("selectCommunityActivityRecipients", () => {
  it("excludes the author and dedupes candidates", () => {
    expect(selectCommunityActivityRecipients([1, 2, 2, 3, 1], 1)).toEqual([2, 3]);
  });

  it("caps fan-out", () => {
    const ids = Array.from({ length: COMMUNITY_ACTIVITY_MAX_RECIPIENTS + 50 }, (_, i) => i + 2);
    const recipients = selectCommunityActivityRecipients(ids, 1);
    expect(recipients).toHaveLength(COMMUNITY_ACTIVITY_MAX_RECIPIENTS);
    expect(recipients[0]).toBe(2);
  });

  it("returns empty when only the author opted in", () => {
    expect(selectCommunityActivityRecipients([7], 7)).toEqual([]);
  });
});

describe("communityActivityBody", () => {
  it("collapses whitespace and clips long messages", () => {
    expect(communityActivityBody("Ana", "  thank\nyou  ")).toBe("Ana shared gratitude: thank you");
    const long = communityActivityBody("Ana", "x".repeat(200));
    expect(long.endsWith("…")).toBe(true);
    expect(long.length).toBeLessThan(160);
  });
});
