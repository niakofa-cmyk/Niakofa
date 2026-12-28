import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

describe("community delete limiter", () => {
  it("gives Moment/media deletion its own budget, separate from posting", async () => {
    const limiter = await fs.readFile(new URL("../middlewares/rate-limit.ts", import.meta.url), "utf8");
    const stories = await fs.readFile(new URL("../routes/community-stories.ts", import.meta.url), "utf8");
    const media = await fs.readFile(new URL("../routes/media-assets-v21.ts", import.meta.url), "utf8");
    expect(limiter).toMatch(/communityDeleteLimiter = makeLimiter\(\{[\s\S]*?limit: 30,[\s\S]*?prefix: "community-delete"/);
    expect(limiter).toMatch(/communityPostLimiter = makeLimiter\(\{[\s\S]*?limit: 5,[\s\S]*?prefix: "community-post"/);
    expect(stories).toContain('router.delete("/community/stories/:id", requireAuth, requireApproved, communityDeleteLimiter');
    expect(media).toContain('router.delete("/media-assets/:id", requireAuth, requireApproved, communityDeleteLimiter');
  });
});
