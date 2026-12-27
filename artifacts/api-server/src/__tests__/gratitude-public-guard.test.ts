import { isPublicGratitudePost, parseGratitudePostId } from "../lib/gratitude-public-guard";

describe("gratitude public guard", () => {
  it("only approved posts are public", () => {
    expect(isPublicGratitudePost({ moderation_status: "approved" })).toBe(true);
    expect(isPublicGratitudePost({ moderation_status: "pending" })).toBe(false);
    expect(isPublicGratitudePost({ moderation_status: "rejected" })).toBe(false);
    expect(isPublicGratitudePost(null)).toBe(false);
    expect(isPublicGratitudePost(undefined)).toBe(false);
  });

  it("parses only whole positive ids", () => {
    expect(parseGratitudePostId("12")).toBe(12);
    expect(parseGratitudePostId("1.5")).toBeNull();
    expect(parseGratitudePostId("12abc")).toBeNull();
    expect(parseGratitudePostId("-3")).toBeNull();
    expect(parseGratitudePostId("0")).toBeNull();
    expect(parseGratitudePostId(undefined)).toBeNull();
    expect(parseGratitudePostId(["1", "2"])).toBeNull();
  });
});
