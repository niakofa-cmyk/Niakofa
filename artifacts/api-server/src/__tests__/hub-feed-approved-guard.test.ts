import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const feedPath = new URL("../routes/community-hub-feed.ts", import.meta.url);

// The Hub feed read mounted requireAuth only, so a pending/denied/suspended
// account (or one pending deletion) could read Hub posts, comments, and open
// requests even though the media endpoints and every other community read
// require an approved account. The write routes relied on the membership
// check alone, which does not cover trust/deletion standing. The new-post
// broadcast also carried the full post body and author to every
// authenticated socket; clients only use hub_id to refetch.
describe("hub feed approved-account guard", () => {
  it("requires an approved account for the feed read and writes", async () => {
    const src = await fs.readFile(feedPath, "utf8");
    const guarded = [
      /router\.get\("\/community\/hubs\/:hubId\/feed", requireAuth, requireApproved,/,
      /router\.post\("\/community\/hubs\/:hubId\/posts", requireAuth, requireApproved, communityPostLimiter,/,
      /router\.post\("\/community\/hubs\/:hubId\/posts\/:postId\/media", requireAuth, requireApproved, communityPostLimiter,/,
      /router\.post\("\/community\/hubs\/:hubId\/posts\/:postId\/comments", requireAuth, requireApproved, communityPostLimiter,/,
      /router\.post\("\/community\/hubs\/:hubId\/posts\/:postId\/reactions", requireAuth, requireApproved, communityLikeLimiter,/,
    ];
    for (const pattern of guarded) {
      expect(src).toMatch(pattern);
    }
  });

  it("broadcasts only a refresh trigger for a new Hub post", async () => {
    const src = await fs.readFile(feedPath, "utf8");
    expect(src).toMatch(
      /type: "hub_community_post_created",\s+payload: \{ hub_id: hubId, post_id: post\.id, change: "created" \},/,
    );
    expect(src).not.toMatch(
      /broadcast\(\{ type: "hub_community_post_created", payload: publicPost \}\)/,
    );
  });

  it("keeps the caller's own hub lookup open", async () => {
    const src = await fs.readFile(feedPath, "utf8");
    expect(src).toMatch(/router\.get\("\/community\/my-hub", requireAuth, async/);
  });
});
