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
    for (const path of ["/leaderboard", "/Leaderboard/cities", "/audio-circles/community-stats"]) {
      expect((await request(app).get(path)).body.error_code).toBe("FEATURE_DEFERRED");
    }
    expect((await request(app).post("/leaderboard/recalculate")).status).toBe(403);
    for (const path of ["/requests", "/gratitude", "/community/exchange/listings", "/users/1"]) {
      expect((await request(app).get(path)).status).toBe(200);
    }
  });

  it("sends no live ranking, hides scores from other members, and pays no tier multiplier", () => {
    expect(source("../routes/leaderboard.ts")).toMatch(/if \(!isFeatureEnabled\("REWARDS"\)\) return;/);
    expect(source("../routes/users.ts")).toContain("trust_score: showScores ? user.trust_score : null");
    expect(source("../lib/community-pool.ts")).toContain('isFeatureEnabled("REWARDS") ? getTierWageMultiplier(tier) : 1');
  });

  it("nulls trust scores in helper lists and help-chain responses", () => {
    for (const path of ["../routes/helpers.ts", "../routes/requests.ts", "../routes/recurring.ts"]) {
      expect(source(path)).toContain('isFeatureEnabled("REWARDS")');
    }
    expect(source("../routes/helpers.ts")).toContain('trust_score: isFeatureEnabled("REWARDS") ? h.trust_score : null');
  });

  it("never deletes or rewrites tier history", () => {
    for (const path of ["../lib/leader-tier.ts", "../middlewares/launch-gate.ts"]) {
      expect(source(path)).not.toMatch(/\.(delete|update|insert)\(/);
    }
  });
});
