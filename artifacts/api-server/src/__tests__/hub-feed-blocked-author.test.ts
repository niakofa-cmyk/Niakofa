import { readFileSync } from "node:fs";

const hubFeed = readFileSync(
  new URL("../routes/community-hub-feed.ts", import.meta.url),
  "utf8",
);

describe("hub feed blocked-author privacy", () => {
  it("hides blocked-pair authors from every hub read surface", () => {
    const count = (needle: string) => hubFeed.split(needle).length - 1;
    // Feed posts, post count, media list, saved media, and single-media
    // visibility all key on the post author, so a blocked pair's name,
    // avatar, body, and media never reach the viewer (own posts exempt
    // inside blockedAuthorExclusion).
    expect(
      count("blockedAuthorExclusion(req.authenticatedUserId!, hubCommunityPostsTable.author_id)"),
    ).toBe(4);
    expect(
      count("blockedAuthorExclusion(userId, hubCommunityPostsTable.author_id)"),
    ).toBe(1);
    // Comments on visible posts hide blocked-pair commenters.
    expect(
      count("blockedAuthorExclusion(req.authenticatedUserId!, hubCommunityPostCommentsTable.author_id)"),
    ).toBe(1);
    // Open requests listed in the feed hide blocked-pair requesters.
    expect(
      count("blockedAuthorExclusion(req.authenticatedUserId!, requestsTable.requester_id)"),
    ).toBe(1);
  });
});
