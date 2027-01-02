import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import express from "express";
import request from "supertest";
import type * as LaunchFlags from "../lib/launch-flags";

let isAdmin = false;
const handler = jest.fn();

let app: express.Express;
let flags: typeof LaunchFlags;
beforeAll(async () => {
  const { createLaunchGate } = await import("../middlewares/launch-gate");
  flags = await import("../lib/launch-flags");
  const launchGate = createLaunchGate({
    authenticate: async (_req, _res, next) => next(),
    isAdmin: async () => isAdmin,
  });
  app = express();
  app.use((req, _res, next) => {
    const id = req.headers["x-user"];
    if (id) req.authenticatedUserId = Number(id);
    next();
  });
  app.use(launchGate);
  app.use((_req, res) => { handler(); res.json({ ok: true }); });
});
afterEach(() => { isAdmin = false; handler.mockClear(); for (const key of Object.keys(process.env)) if (key.startsWith("FEATURE_")) delete process.env[key]; });

describe("deferred Griot Hubs and Diaspora", () => {
  it.each([
    ["post", "/griot/hubs"],
    ["post", "/griot/hubs/3/pledges"],
    ["post", "/GRIOT/Hubs/3/pledges"],
    ["patch", "/griot/hubs/3/leaders/4/approve"],
    ["get", "/griot/hubs/3/summary"],
    ["post", "/diaspora/hub-memberships"],
    ["patch", "/diaspora/hub-memberships/999999"],
    ["delete", "/diaspora/hub-memberships/999999"],
    ["post", "/admin/griot/hubs/3/review"],
    ["patch", "/admin/accounts/42/diaspora-home-hub"],
  ] as const)("blocks a normal user: %s %s", async (method, path) => {
    const res = await request(app)[method](path).set("x-user", "5");
    expect(res.status).toBe(403);
    expect(res.body.error_code).toBe("FEATURE_DEFERRED");
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([
    ["post", "/family"],
    ["get", "/family/2/memories"],
    ["delete", "/family/2"],
    ["post", "/family/2/stories/keep-moment"],
    ["post", "/nia/chat"],
    ["post", "/Nia/analyze-image"],
    ["get", "/nia/context"],
  ] as const)("blocks deferred Legacy and Nia APIs: %s %s", async (method, path) => {
    expect((await request(app)[method](path).set("x-user", "5")).status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([
    ["post", "/community/hubs/3/posts"],
    ["post", "/community/hubs/3/posts/9/media"],
    ["post", "/community/hubs/3/posts/9/comments"],
    ["post", "/Community/Hubs/3/posts/9/reactions"],
    ["delete", "/community/hubs/999999/posts/888888"],
  ] as const)("blocks hub-feed writes while Hubs are deferred: %s %s", async (method, path) => {
    const res = await request(app)[method](path).set("x-user", "5");
    expect(res.status).toBe(403);
    expect(res.body.error_code).toBe("FEATURE_DEFERRED");
    expect(res.body).not.toHaveProperty("membership");
    expect(res.body).not.toHaveProperty("post");
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([
    ["signed-out", undefined],
    ["unapproved", "11"],
    ["suspended", "12"],
    ["approved unrelated", "13"],
    ["former member", "14"],
    ["approved member", "15"],
  ])("rejects deferred Hub feed writes for %s actors", async (_actor, userId) => {
    const pendingRequests = [
      request(app).post("/diaspora/hub-memberships").send({ hub_id: 999999 }),
      request(app).patch("/diaspora/hub-memberships/999999").send({ status: "approved" }),
      request(app).delete("/diaspora/hub-memberships/999999"),
      request(app).post("/community/hubs/999999/posts").send({ body: "synthetic post" }),
      request(app).post("/community/hubs/999999/posts/888888/comments").send({ body: "synthetic comment" }),
      request(app).post("/community/hubs/999999/posts/888888/reactions").send({ reaction: "heart" }),
      request(app).delete("/community/hubs/999999/posts/888888"),
    ];
    for (const pending of pendingRequests) {
      const res = await (userId ? pending.set("x-user", userId) : pending);
      expect(res.status).toBe(403);
      expect(res.body).toEqual({
        error: "This part of Niakofa is coming later.",
        error_code: "FEATURE_DEFERRED",
      });
      expect(handler).not.toHaveBeenCalled();
    }
  });

  it("keeps hub-feed reads open for the core Community home and media", async () => {
    for (const path of ["/community/hubs/3/feed", "/community/hubs/3/media", "/community/hubs/3/saved-media", "/community/my-hub"]) {
      expect((await request(app).get(path).set("x-user", "5")).status).toBe(200);
    }
    handler.mockClear();
    const deletion = await request(app).delete("/community/hubs/3/posts/9").set("x-user", "5");
    expect(deletion.status).toBe(403);
    expect(deletion.body.error_code).toBe("FEATURE_DEFERRED");
    expect(handler).not.toHaveBeenCalled();
    process.env["FEATURE_DIASPORA"] = "true";
    expect((await request(app).post("/community/hubs/3/posts").set("x-user", "5")).status).toBe(200);
    expect((await request(app).delete("/community/hubs/3/posts/9").set("x-user", "5")).status).toBe(200);
  });

  it("keeps privacy erasure available", async () => {
    expect((await request(app).delete("/nia/memory").set("x-user", "5")).status).toBe(200);
    expect((await request(app).delete("/diaspora/dna/connections/9").set("x-user", "5")).status).toBe(200);
  });

  it("turns Nia chat and image help on independently", async () => {
    process.env["FEATURE_NIA_CORE_ASSIST"] = "true";
    expect((await request(app).post("/nia/analyze-image").set("x-user", "5")).status).toBe(200);
    expect((await request(app).post("/nia/chat").set("x-user", "5")).status).toBe(403);
  });

  it("keeps Legacy uploads off when only Legacy is restored", async () => {
    process.env["FEATURE_FAMILY_LEGACY"] = "true";
    expect((await request(app).get("/family/2/memories").set("x-user", "5")).status).toBe(200);
    expect((await request(app).post("/family/2/members/import-gedcom").set("x-user", "5")).status).toBe(403);
  });

  it("refuses game APIs and marks Kids links noindex", async () => {
    const { deferredKidsGate } = await import("../middlewares/deferred-kids");
    const games = express();
    games.use(deferredKidsGate);
    games.use((_req, res) => { res.send("app shell"); });
    expect((await request(games).post("/api/game/score")).status).toBe(403);
    const page = await request(games).get("/kids/wfm/");
    expect(page.text).toBe("app shell");
    expect(page.headers["x-robots-tag"]).toContain("noindex");
    expect((await request(games).get("/api/requests")).status).toBe(200);
  });

  it("lets an admin read for audit but not write", async () => {
    isAdmin = true;
    expect((await request(app).get("/griot/hubs/3/pledges").set("x-user", "1")).status).toBe(200);
    expect((await request(app).post("/griot/hubs").set("x-user", "1")).status).toBe(403);
    expect((await request(app).patch("/admin/accounts/42/diaspora-home-hub").set("x-user", "1")).status).toBe(403);
  });

  it("leaves core help, Exchange, civic and notifications alone", async () => {
    for (const path of ["/requests", "/community-exchange/listings", "/civic/resources", "/notifications"]) {
      expect((await request(app).post(path).set("x-user", "5")).status).toBe(200);
    }
  });

  it("gives hub leaders no trust bonus until the flag is on", () => {
    const longAgo = new Date("2020-01-01T00:00:00Z");
    expect(flags.activeHubLeadershipBonus(longAgo, true)).toBe(0);
    process.env["FEATURE_DIASPORA"] = "true";
    expect(flags.activeHubLeadershipBonus(longAgo, true)).toBeGreaterThan(0);
  });
});

describe("deferred leaderboards and rewards", () => {
  const rewardPaths = [
    "/leaderboard",
    "/leaderboard/cities",
    // /audio-circles/community-stats is no longer a reward API: its
    // rewards machinery retired in §11 item (2.9)(vi); it serves
    // factual activity counts only.
  ];

  it.each([
    ["signed-out", undefined],
    ["unapproved", "11"],
    ["suspended", "12"],
    ["approved unrelated", "13"],
    ["approved member", "15"],
  ])("blocks %s actors from reward APIs", async (_actor, userId) => {
    isAdmin = false;
    for (const path of rewardPaths) {
      let pending = request(app).get(path);
      if (userId) pending = pending.set("x-user", userId);
      const res = await pending;
      expect(res.status).toBe(403);
      expect(res.body).toEqual({
        error: "This part of Niakofa is coming later.",
        error_code: "FEATURE_DEFERRED",
      });
      expect(handler).not.toHaveBeenCalled();
    }
  });

  it("preserves admin audit reads but blocks leaderboard recalculation writes", async () => {
    isAdmin = true;
    for (const path of rewardPaths) {
      expect((await request(app).get(path).set("x-user", "1")).status).toBe(200);
    }
    expect(handler).toHaveBeenCalledTimes(rewardPaths.length);
    handler.mockClear();

    const write = await request(app)
      .post("/leaderboard/recalculate")
      .set("x-user", "1");
    expect(write.status).toBe(403);
    expect(write.body.error_code).toBe("FEATURE_DEFERRED");
    expect(handler).not.toHaveBeenCalled();
  });
});
