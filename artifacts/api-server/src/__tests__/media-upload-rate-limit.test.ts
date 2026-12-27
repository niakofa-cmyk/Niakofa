import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import express from "express";
import request from "supertest";
import {
  createMediaUploadLimiter,
  MEDIA_UPLOAD_LIMIT,
  MEDIA_UPLOAD_WINDOW_MS,
} from "../middlewares/rate-limit.js";

describe("media upload-session rate limit", () => {
  it("limits by authenticated user while allowing ordinary uploads and separate users", async () => {
    const app = express();
    app.use((req, _res, next) => {
      req.authenticatedUserId = Number(req.header("x-test-user-id"));
      next();
    });
    app.post(
      "/media-assets/uploads",
      createMediaUploadLimiter({
        windowMs: 60_000,
        limit: 2,
        prefix: "media-upload-rate-limit-test",
        skip: () => false,
      }),
      (_req, res) => res.status(201).json({ media_asset_id: 42 }),
    );

    await request(app).post("/media-assets/uploads").set("x-test-user-id", "101").expect(201);
    await request(app).post("/media-assets/uploads").set("x-test-user-id", "101").expect(201);
    const limited = await request(app)
      .post("/media-assets/uploads")
      .set("x-test-user-id", "101")
      .expect(429);
    expect(limited.body.error).toMatch(/started several uploads/);
    await request(app).post("/media-assets/uploads").set("x-test-user-id", "202").expect(201);
  });

  it("fails closed with 503 when production has no shared counter", async () => {
    const previousNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      const app = express();
      app.use((req, _res, next) => {
        req.authenticatedUserId = 303;
        next();
      });
      app.post(
        "/media-assets/uploads",
        createMediaUploadLimiter({
          prefix: "media-upload-fail-closed-test",
          skip: () => false,
        }),
        (_req, res) => res.status(201).json({ media_asset_id: 43 }),
      );

      const blocked = await request(app).post("/media-assets/uploads").expect(503);
      expect(blocked.body.error).toMatch(/rate protection could not be verified/);
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
  });

  it("uses a shared production counter and attaches only to upload-session creation", () => {
    expect(MEDIA_UPLOAD_WINDOW_MS).toBe(60 * 60 * 1000);
    expect(MEDIA_UPLOAD_LIMIT).toBe(30);

    const route = readFileSync("src/routes/media-assets-v21.ts", "utf8");
    const limiter = readFileSync("src/middlewares/rate-limit.ts", "utf8");
    expect(route).toMatch(
      /router\.post\("\/media-assets\/uploads", requireAuth, requireApproved, mediaUploadLimiter/,
    );
    expect(limiter).toMatch(/createMediaUploadLimiter[\s\S]*?failClosed: true/);
    expect(limiter).toMatch(/keyGenerator: \(req\) => userOrIpKey\(req, prefix\)/);
  });
});
