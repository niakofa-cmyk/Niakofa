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

describe("leaderboard rank re-sequencing after blocked-pair filtering", () => {
  it("renumbers visible ranks and recomputes neighborhood-top on both paths", async () => {
    const src = await fs.readFile(new URL("../routes/leaderboard.ts", import.meta.url), "utf8");
    // Rank gaps (1, 3, 4) would hint a hidden entry's position, and a
    // removed neighborhood top would leave the badge absent instead of
    // promoting the next visible helper.
    expect(src).toContain("export function resequenceLeaderboardEntries(");
    expect(src).toContain("rank: i + 1");
    expect(src).toContain("id: entry.anonymous ? -(i + 1) : entry.id");
    expect(src).toContain("is_neighborhood_top: isNeighborhoodTop");
    // Both the realtime delivery and the HTTP fetch re-sequence after
    // filtering, not before.
    const ws = src.slice(
      src.indexOf("async function deliverLeaderboardUpdate"),
      src.indexOf("export async function broadcastLeaderboardUpdate"),
    );
    expect(ws).toContain(
      "resequenceLeaderboardEntries(\n          entries.filter((entry) => !blockedIds.has(entry.id))",
    );
    const http = src.slice(
      src.indexOf('router.get("/leaderboard"'),
      src.indexOf('router.get("/leaderboard/cities"'),
    );
    expect(http).toContain(
      "resequenceLeaderboardEntries(\n      entries.filter((entry) => !blockedIds.has(entry.id))",
    );
  });
});
