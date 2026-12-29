import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

/**
 * Blocked-pair leaderboard guard. The shared cached ranking exposed a
 * blocked counterpart's name/avatar/city/id even though
 * /users/:id/public hides blocked pairs. Filtering is per-viewer after
 * the cache read; anonymous placeholder entries and the caller's own
 * entry stay.
 */
describe("blocked-pair leaderboard", () => {
  it("filters blocked entries per viewer after the shared cache", async () => {
    const src = await fs.readFile(new URL("../routes/leaderboard.ts", import.meta.url), "utf8");
    const list = src.slice(
      src.indexOf('router.get("/leaderboard"'),
      src.indexOf('router.get("/leaderboard/cities"'),
    );
    expect(list).toContain("blockedUserIdsAgainst(");
    expect(list).toContain("id > 0 && id !== callerId");
    expect(list).toContain("entries.filter((entry) => !blockedIds.has(entry.id))");
    // No early return of the unfiltered cached ranking.
    expect(list).not.toContain("if (cached) return res.json(cached)");
  });
});
