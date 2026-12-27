import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import express from "express";
import request from "supertest";

let isAdmin = false;
const handler = jest.fn();
jest.unstable_mockModule("@workspace/db", () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ is_admin: isAdmin }] }) }) }) },
  usersTable: {},
}));
jest.unstable_mockModule("drizzle-orm", () => ({ eq: jest.fn() }));
jest.unstable_mockModule("../middlewares/auth", () => ({
  requireAuth: async (_req: unknown, _res: unknown, next: () => void) => next(),
}));

let app: express.Express;
let flags: typeof import("../lib/launch-flags");
beforeAll(async () => {
  const { launchGate } = await import("../middlewares/launch-gate");
  flags = await import("../lib/launch-flags");
  app = express();
  app.use((req, _res, next) => {
    const id = req.headers["x-user"];
    if (id) req.authenticatedUserId = Number(id);
    next();
  });
  app.use(launchGate);
  app.use((_req, res) => { handler(); res.json({ ok: true }); });
});
afterEach(() => { isAdmin = false; handler.mockClear(); delete process.env["FEATURE_DIASPORA"]; });

describe("deferred Griot Hubs and Diaspora", () => {
  it.each([
    ["post", "/griot/hubs"],
    ["post", "/griot/hubs/3/pledges"],
    ["post", "/GRIOT/Hubs/3/pledges"],
    ["patch", "/griot/hubs/3/leaders/4/approve"],
    ["get", "/griot/hubs/3/summary"],
    ["post", "/diaspora/hub-memberships"],
    ["post", "/admin/griot/hubs/3/review"],
  ] as const)("blocks a normal user: %s %s", async (method, path) => {
    const res = await request(app)[method](path).set("x-user", "5");
    expect(res.status).toBe(403);
    expect(res.body.error_code).toBe("FEATURE_DEFERRED");
    expect(handler).not.toHaveBeenCalled();
  });

  it("lets an admin read for audit but not write", async () => {
    isAdmin = true;
    expect((await request(app).get("/griot/hubs/3/pledges").set("x-user", "1")).status).toBe(200);
    expect((await request(app).post("/griot/hubs").set("x-user", "1")).status).toBe(403);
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
