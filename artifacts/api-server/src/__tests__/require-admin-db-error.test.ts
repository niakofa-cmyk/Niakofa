import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { NextFunction, Request, Response } from "express";

// Chainable drizzle select mock: db.select(...).from(...).where(...).limit(1)
// resolves (or rejects) with whatever the current test stages.
const limitMock = jest.fn<() => Promise<unknown[]>>();
const chain = {
  from: jest.fn(() => chain),
  where: jest.fn(() => chain),
  limit: limitMock,
};
const db = { select: jest.fn(() => chain) };
const usersTable = {
  id: "id",
  is_admin: "is_admin",
  approval_status: "approval_status",
  token_version: "token_version",
  is_suspended: "is_suspended",
  trust_score: "trust_score",
  deletion_status: "deletion_status",
};

jest.unstable_mockModule("@workspace/db", () => ({ db, usersTable }));
jest.unstable_mockModule("drizzle-orm", () => ({ eq: jest.fn(() => ({})) }));

const { requireAdmin } = await import("../middlewares/authz.js");

function makeReqRes(authenticatedUserId?: number, authenticatedTokenVersion?: number) {
  const req = { authenticatedUserId, authenticatedTokenVersion } as unknown as Request;
  const json = jest.fn();
  const res = {
    status: jest.fn(() => ({ json })),
    json,
  } as unknown as Response & { status: jest.Mock; json: jest.Mock };
  const next = jest.fn() as unknown as NextFunction & jest.Mock;
  return { req, res, next, json };
}

const adminRow = {
  is_admin: true,
  approval_status: "approved",
  token_version: 3,
  is_suspended: false,
  trust_score: 10,
  deletion_status: "active",
};

beforeEach(() => {
  jest.clearAllMocks();
  chain.from.mockImplementation(() => chain);
  chain.where.mockImplementation(() => chain);
  db.select.mockImplementation(() => chain);
});

describe("requireAdmin DB-error handling", () => {
  it("fails closed with a retryable 503 when the admin lookup throws", async () => {
    limitMock.mockRejectedValueOnce(new Error("connection terminated"));
    const { req, res, next, json } = makeReqRes(7, 3);

    await requireAdmin()(req, res, next);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(json).toHaveBeenCalledWith({
      error: "Authentication service unavailable",
      error_code: "AUTH_BACKEND_UNAVAILABLE",
    });
    expect(next).not.toHaveBeenCalled();
  });

  it("still admits an approved, good-standing admin when the DB answers", async () => {
    limitMock.mockResolvedValueOnce([adminRow]);
    const { req, res, next } = makeReqRes(7, 3);

    await requireAdmin()(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it("still rejects a non-admin with 403 when the DB answers", async () => {
    limitMock.mockResolvedValueOnce([{ ...adminRow, is_admin: false }]);
    const { req, res, next, json } = makeReqRes(7, 3);

    await requireAdmin()(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({ error: "Forbidden: Admin access required" });
    expect(next).not.toHaveBeenCalled();
  });

  it("still rejects an unauthenticated request with 401 without touching the DB", async () => {
    const { req, res, next } = makeReqRes(undefined, undefined);

    await requireAdmin()(req, res, next);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(db.select).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });
});
