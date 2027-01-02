import { describe, expect, it, jest } from "@jest/globals";
import { readFileSync } from "node:fs";
import express from "express";
import request from "supertest";

jest.unstable_mockModule("@workspace/db", () => ({ db: {}, usersTable: {} }));
jest.unstable_mockModule("drizzle-orm", () => ({ eq: jest.fn() }));
jest.unstable_mockModule("../middlewares/auth", () => ({ requireAuth: jest.fn() }));

const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("no leaderboard or rewards", () => {
  it("blocks the leaderboard and reputation APIs directly, leaving core paths open", async () => {
    const { launchGate } = await import("../middlewares/launch-gate");
    const app = express();
    app.use(launchGate);
    app.use((_req, res) => { res.json({ ok: true }); });
    for (const path of ["/leaderboard", "/Leaderboard/cities"]) {
      expect((await request(app).get(path)).body.error_code).toBe("FEATURE_DEFERRED");
    }
    expect((await request(app).post("/leaderboard/recalculate")).status).toBe(403);
    // /audio-circles/community-stats stays open: §11 item (2.9)(vi)
    // retired its rewards machinery, leaving factual counts only.
    for (const path of ["/requests", "/gratitude", "/community/exchange/listings", "/users/1", "/audio-circles/community-stats"]) {
      expect((await request(app).get(path)).status).toBe(200);
    }
  });

  it("sends no live ranking, hides scores from other members, and pays no tier multiplier", () => {
    expect(source("../routes/leaderboard.ts")).toMatch(/if \(!isFeatureEnabled\("REWARDS"\)\) return;/);
    expect(source("../routes/users.ts")).toContain("trust_score: showScores ? user.trust_score : null");
    // Adopted 2026-12-30 (payment redesign item 1): the compensation floor
    // carries NO tier multiplier at all — stronger than gating it behind
    // REWARDS. community-pool.ts must not reference the tier wage
    // multiplier in any form.
    expect(source("../lib/community-pool.ts")).not.toContain("getTierWageMultiplier");
  });

  it("ranks only helpers in good standing, in entries and cities alike", () => {
    const leaderboard = source("../routes/leaderboard.ts");
    // Denied/pending, suspended, banned, or pending-deletion helpers must not
    // keep a public rank (name/avatar/city) when REWARDS returns, nor leak
    // their city through /leaderboard/cities meanwhile.
    expect(leaderboard).toContain('eq(usersTable.approval_status, "approved")');
    expect(leaderboard).toContain("eq(usersTable.is_suspended, false)");
    expect(leaderboard).toContain('eq(usersTable.deletion_status, "active")');
    expect(leaderboard).toContain("trust_score} > -1");
    expect(leaderboard.match(/\.where\(rankableHelper\)/g)).toHaveLength(2);
  });

  it("nulls trust scores in helper lists and help-chain responses", () => {
    for (const path of ["../routes/helpers.ts", "../routes/requests.ts", "../routes/recurring.ts"]) {
      expect(source(path)).toContain('isFeatureEnabled("REWARDS")');
    }
    expect(source("../routes/helpers.ts")).toContain('trust_score: isFeatureEnabled("REWARDS") ? h.trust_score : null');
  });

  it("omits public helper and profile counters while preserving private owner history", () => {
    const users = source("../routes/users.ts");
    expect(users).toContain('const showScores = isFeatureEnabled("REWARDS") || callerId === id;');
    expect(users).toMatch(/help_count:\s*showScores\s*\?\s*user\.help_count\s*:\s*undefined/);
    expect(users).toMatch(/no_show_count:\s*showScores\s*\?\s*\(user\.no_show_count \?\? 0\)\s*:\s*undefined/);

    const helpers = source("../routes/helpers.ts");
    expect(helpers).toMatch(/help_count:\s*isFeatureEnabled\("REWARDS"\)\s*\?\s*h\.help_count\s*:\s*undefined/);
    expect(helpers).toMatch(/help_count:\s*showRewardMetrics\s*\?\s*\(helper\.help_count \?\? 0\)\s*:\s*undefined/);

    const recurring = source("../routes/recurring.ts");
    expect(recurring).toMatch(/help_count:\s*isFeatureEnabled\("REWARDS"\)\s*\?\s*h\.help_count\s*:\s*undefined/);

    const serializedProfile = (callerId: number, targetId: number) => {
      const showScores = false || callerId === targetId;
      return JSON.parse(JSON.stringify({
        help_count: showScores ? 17 : undefined,
        no_show_count: showScores ? 2 : undefined,
      })) as Record<string, number>;
    };
    expect(serializedProfile(21, 22)).toEqual({});
    expect(serializedProfile(21, 21)).toEqual({ help_count: 17, no_show_count: 2 });
  });

  it("never deletes or rewrites tier history", () => {
    for (const path of ["../lib/leader-tier.ts", "../middlewares/launch-gate.ts"]) {
      expect(source(path)).not.toMatch(/\.(delete|update|insert)\(/);
    }
  });
});
