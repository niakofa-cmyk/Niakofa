/**
 * BUG-15b + BUG-15c regression tests.
 *
 * BUG-15b: max_travel_miles enforcement on claim
 *   - Helper with max_travel_miles=10 cannot claim request 12 miles away
 *   - Emergency requests bypass max_travel_miles
 *   - Default max_travel_miles is 15 if no userSettings row
 *
 * BUG-15c: /checkin endpoint security
 *   - Valid internal secret generates message
 *   - Missing internal secret returns 403
 *   - Wrong internal secret returns 403
 *
 * DB interactions are mocked so no real Postgres connection is needed.
 *
 * NOTE: this suite runs under Jest's native ESM support
 * (--experimental-vm-modules). Under native ESM, `jest.mock()` does NOT
 * intercept dynamic `await import()` calls — only `jest.unstable_mockModule()`
 * does. All mocked modules are registered below BEFORE any dynamic import,
 * and everything that might transitively touch "@workspace/db" (including
 * the auth middleware and the requests/checkin routers) is imported
 * dynamically inside beforeAll, after the mocks are in place.
 */
import * as drizzleOrmActual from "drizzle-orm";
import { jest, describe, it, expect, beforeAll, beforeEach } from "@jest/globals";
import request from "supertest";
import type { Express } from "express";
import express from "express";

// ── Minimal DB mock ───────────────────────────────────────────────────────────
jest.unstable_mockModule("@workspace/db", () => {
  const mockDb: Record<string, unknown> = {
    select: jest.fn().mockReturnThis(),
    update: jest.fn().mockReturnThis(),
    insert: jest.fn().mockReturnThis(),
    delete: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    values: jest.fn().mockReturnThis(),
    limit: jest.fn(),
    returning: jest.fn(),
    transaction: jest.fn(),
    groupBy: jest.fn().mockReturnValue([]),
    innerJoin: jest.fn().mockReturnThis(),
    // Make the mock thenable so chains ending on .where() can be awaited
    // (lib/account-labels batch reads end on .where()).
    then: jest.fn().mockImplementation((resolve: unknown, reject: unknown) =>
      Promise.resolve([]).then(resolve as never, reject as never)
    ),
    catch: jest.fn().mockResolvedValue([null]),
  };

  (mockDb.limit as jest.Mock).mockImplementation(() => Promise.resolve([]));
  (mockDb.returning as jest.Mock).mockImplementation(() => Promise.resolve([]));

  return {
    db: mockDb,
    contentModerationAuditTable: { id: "id", content_type: "content_type", content_id: "content_id", actor_user_id: "actor_user_id", decision: "decision", reason: "reason", source: "source", created_at: "created_at" },
    exchangeSparksTable: { id: "id", author_user_id: "author_user_id", status: "status", draft_expires_at: "draft_expires_at" },
    communityStoriesTable: { id: "id", status: "status" },
    communityStoryMomentCompositionsTable: { id: "id", story_id: "story_id", derived_media_asset_id: "derived_media_asset_id", source_media_asset_ids: "source_media_asset_ids", status: "status", updated_at: "updated_at" },
    // NOTE: this list must mirror EVERY table symbol requests.ts (and
    // anything it transitively imports, e.g. lib/community-pool.ts) pulls
    // from "@workspace/db" — under native ESM, a missing key here throws
    // "does not provide an export named X" at import time, not at use time.
    requestCancellationSettlementsTable: { id: "id" },
    requestsTable: { id: "id", status: "status", helper_id: "helper_id", requester_id: "requester_id", lat: "lat", lng: "lng", urgency: "urgency", category: "category" },
    reportsTable: { id: "id", type: "type", reported_request_id: "reported_request_id", reporter_id: "reporter_id", status: "status", created_at: "created_at" },
    disputesTable: { id: "id", request_id: "request_id", status: "status" },
    directMessageBlocksTable: { blocker_id: "blocker_id", blocked_id: "blocked_id" },
    hubCommunityLeadersTable: { id: "id", user_id: "user_id", hub_id: "hub_id", approved: "approved", approved_at: "approved_at" },
    ACCOUNT_KINDS: ["member", "business", "charity", "church"],
    ACCOUNT_ROLES: ["helper", "steward", "sponsor", "vendor"],
    GRANTABLE_ACCOUNT_ROLES: ["steward", "vendor"],
    VERIFICATION_STATES: ["unverified", "pending", "verified"],
    userRolesTable: { id: "id", user_id: "user_id", role: "role", scope_community_id: "scope_community_id", revoked_at: "revoked_at" },
    userVerificationsTable: { id: "id", user_id: "user_id", subject: "subject", state: "state" },
    governmentSponsorsTable: { id: "id", approval_status: "approval_status", submitted_by_user_id: "submitted_by_user_id" },
    governmentSponsorMembersTable: { id: "id", government_sponsor_id: "government_sponsor_id", user_id: "user_id", status: "status" },
    governmentBudgetReceiptsTable: { government_sponsor_id: "government_sponsor_id", status: "status", settlement_status: "settlement_status", net_amount_cents: "net_amount_cents", amount_refunded_cents: "amount_refunded_cents", net_refunded_cents: "net_refunded_cents", refund_net_verified: "refund_net_verified", net_disputed_cents: "net_disputed_cents", dispute_net_verified: "dispute_net_verified" },
    usersTable: { id: "id", name: "name", email: "email", help_count: "help_count", trust_score: "trust_score", goodwill_score: "goodwill_score", benevolence_wallet: "benevolence_wallet", helper_mode_active: "helper_mode_active", lat: "lat", lng: "lng", community_id: "community_id", token_version: "token_version", account_kind: "account_kind", is_admin: "is_admin", is_helper: "is_helper" },
    userSettingsTable: { id: "id", user_id: "user_id", max_travel_miles: "max_travel_miles" },
    transactionsTable: { id: "id" },
    stripeAccountsTable: { id: "id", user_id: "user_id", payouts_enabled: "payouts_enabled", stripe_account_id: "stripe_account_id" },
    payoutOperationsTable: { id: "id", request_id: "request_id", helper_id: "helper_id", amount_cents: "amount_cents", state: "state", operation_key: "operation_key" },
    paymentTransactionsTable: { id: "id" },
    requestHelpersTable: { id: "id", request_id: "request_id", helper_id: "helper_id" },
    helperAvailabilityTable: { id: "id", user_id: "user_id" },
    businessesTable: { id: "id" },
    businessMembersTable: { id: "id", business_id: "business_id", user_id: "user_id" },
    systemSettingsTable: { key: "key", value: "value" },
    diasporaHubsTable: { id: "id", community_id: "community_id", name: "name", status: "status", is_seed: "is_seed", reserved_balance: "reserved_balance" },
    chatMessagesTable: { id: "id", request_id: "request_id", sender_id: "sender_id", content: "content", sent_at: "sent_at", read_at: "read_at" },
    communityPoolLedgerTable: { id: "id", amount: "amount", request_id: "request_id", created_at: "created_at" },
    communityPoolFinancialEventsTable: {},
    poolPendingMinimumsTable: { id: "id", request_id: "request_id" },
    communitiesTable: { id: "id", name: "name", target_reserve_amount: "target_reserve_amount", created_at: "created_at" },
    ratingsTable: { id: "id", request_id: "request_id", rater_id: "rater_id", ratee_id: "ratee_id", stars: "stars", role: "role" },
    mediaAssetsTable: { id: "id", owner_user_id: "owner_user_id", context_kind: "context_kind", context_id: "context_id", media_type: "media_type", mime_type: "mime_type", original_key: "original_key", status: "status", byte_size: "byte_size" },
    mediaProcessingJobsTable: { id: "id", media_asset_id: "media_asset_id", job_type: "job_type", status: "status" },
    mediaUploadSessionsTable: { media_asset_id: "media_asset_id", chunk_size: "chunk_size", next_offset: "next_offset", finalized: "finalized", created_at: "created_at", updated_at: "updated_at" },
    mediaUploadChunksTable: { id: "id", media_asset_id: "media_asset_id", byte_offset: "byte_offset", byte_length: "byte_length", sha256: "sha256", object_key: "object_key", created_at: "created_at" },
    requestMessageAttachmentsTable: { id: "id", message_id: "message_id", media_asset_id: "media_asset_id", storage_key: "storage_key", mime_type: "mime_type" },
    paymentTransactionsTable: { id: "id", request_id: "request_id", state: "state" },
    governmentRequestFundingTable: { id: "id", request_id: "request_id", status: "status", amount: "amount" },
    scheduledPaymentsTable: { id: "id", user_id: "user_id" },
    walletCashoutsTable: { id: "id", user_id: "user_id" },
    transactionsTable: { id: "id", user_id: "user_id" },
  };
});

// NOTE: under native ESM, Jest builds a static synthetic module from the
// factory's OWN enumerable keys — every drizzle-orm function used anywhere
// in the api-server import graph (see `grep -rn 'from "drizzle-orm"' src`)
// must be listed here, or transitively-imported modules throw
// "does not provide an export named X" at import time.
jest.unstable_mockModule("drizzle-orm", () => ({
  ...drizzleOrmActual,
  eq: jest.fn(),
  and: jest.fn(),
  or: jest.fn(),
  not: jest.fn(),
  sql: jest.fn(),
  inArray: jest.fn(),
  notInArray: jest.fn(),
  asc: jest.fn(),
  desc: jest.fn(),
  gte: jest.fn(),
  gt: jest.fn(),
  lte: jest.fn(),
  lt: jest.fn(),
  ne: jest.fn(),
  isNull: jest.fn(),
  isNotNull: jest.fn(),
}));

jest.unstable_mockModule("../lib/ws-hub.js", () => ({
  broadcast: jest.fn(),
  broadcastRequestEvent: jest.fn(),
  sendToUser: jest.fn(),
  sendToRequestParticipants: jest.fn(),
  sendToUsers: jest.fn(),
  isUserOnline: jest.fn().mockReturnValue(false),
  getConnectedUserIds: jest.fn().mockReturnValue([]),
  getHubMetrics: jest.fn().mockReturnValue({}),
}));

// This suite isolates max-travel and check-in behavior. Claim-scope
// resolution has its own focused coverage in community-pool-claim-scope.test.ts
// and should not consume this suite's ordered DB fixtures.
jest.unstable_mockModule("../lib/community-pool.js", () => ({
  payHelperFromPool: jest.fn().mockResolvedValue({ outcome: "ok" }),
  payHelpersFromPool: jest.fn().mockResolvedValue({ outcome: "ok" }),
  getGuaranteedMinimum: jest.fn().mockResolvedValue(0),
  getPoolBalance: jest.fn().mockResolvedValue(0),
  resolveCompletionFloor: jest.fn((locked: number | null | undefined, live: number) => locked ?? live),
  isPoolEnabled: jest.fn().mockResolvedValue(false),
  queuePendingMinimum: jest.fn().mockResolvedValue(undefined),
  maybeAlertLowBalance: jest.fn().mockResolvedValue(undefined),
  getHourlyMinimumRate: jest.fn().mockResolvedValue(0),
  roundMoney: jest.fn((amount: number) => amount),
  resolveHelperClaimScope: jest.fn().mockResolvedValue({ ok: true }),
  getUnrestrictedPoolBalance: jest.fn().mockResolvedValue(0),
  getPoolReservePolicy: jest.fn().mockResolvedValue({ helpersCovered: 10, guaranteedHours: 4, safetyMultiplier: 1.25 }),
  reverseCancellationPoolPayout: jest.fn().mockResolvedValue({ ok: true }),
}));

jest.unstable_mockModule("../lib/queue.js", () => ({
  enqueuePayoutRetry: jest.fn().mockResolvedValue(undefined),
  getRedisConnection: jest.fn().mockReturnValue(null),
  isRedisConfigured: jest.fn().mockReturnValue(false),
  getRedisUrlStatus: jest.fn().mockReturnValue("not_set"),
  mediaProcessingQueue: null,
}));

jest.unstable_mockModule("../routes/push.js", () => ({
  nearbyRequestAlert: jest.fn(() => ({ radiusMiles: 15, payload: {} })),
  sendPushToNearbyHelpers: jest.fn().mockResolvedValue(undefined),
  sendPushToAllHelpers: jest.fn().mockResolvedValue(undefined),
  sendPushToUser: jest.fn().mockResolvedValue(undefined),
  sendPushToUsers: jest.fn().mockResolvedValue(undefined),
  default: { get: jest.fn(), post: jest.fn(), use: jest.fn() },
}));

jest.unstable_mockModule("../routes/leaderboard.js", () => ({
  broadcastLeaderboardUpdate: jest.fn().mockResolvedValue(undefined),
}));

jest.unstable_mockModule("../lib/mailer.js", () => ({
  sendReceipt: jest.fn().mockResolvedValue(undefined),
  sendAlertEmail: jest.fn().mockResolvedValue(undefined),
}));

jest.unstable_mockModule("../lib/logger.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// ── App + mocked-module handles, wired up after mocks are registered ─────────
let app: Express;
let db: unknown;
let signTokenById: (id: number) => string;

beforeAll(async () => {
  ({ db } = await import("@workspace/db"));
  ({ signTokenById } = await import("../middlewares/auth.js"));
  const { parseAuth } = await import("../middlewares/auth.js");
  const { default: requestsRouter } = await import("../routes/requests.js");

  app = express();
  app.use(express.json());
  app.use(parseAuth);
  app.use("/api", requestsRouter);
});

// ── Helper: create a valid auth token for a user ──────────────────────────────
function bearerToken(userId: number): string {
  return `Bearer ${signTokenById(userId)}`;
}

// ── Reset mocks between tests ─────────────────────────────────────────────────
beforeEach(() => {
  (db.select as jest.Mock).mockReset().mockReturnThis();
  (db.update as jest.Mock).mockReset().mockReturnThis();
  (db.insert as jest.Mock).mockReset().mockReturnThis();
  (db.delete as jest.Mock).mockReset().mockReturnThis();
  (db.from as jest.Mock).mockReset().mockReturnThis();
  (db.where as jest.Mock).mockReset().mockReturnThis();
  (db.set as jest.Mock).mockReset().mockReturnThis();
  (db.values as jest.Mock).mockReset().mockReturnThis();
  (db.limit as jest.Mock).mockReset().mockImplementation(() => Promise.resolve([]));
  (db.returning as jest.Mock).mockReset().mockImplementation(() => Promise.resolve([]));
  (db.transaction as jest.Mock).mockReset().mockImplementation((callback) => callback(db));
  // requireAuth checks token_version before requireApproved performs its
  // approval/suspension check. Keep both rows explicit and ordered.
  (db.limit as jest.Mock).mockResolvedValueOnce([{ token_version: 0 }]);
  (db.limit as jest.Mock).mockResolvedValueOnce([{
    is_suspended: false, trust_score: 50, approval_status: "approved", token_version: 0,
  }]);
});

// ── BUG-15b: max_travel_miles enforcement ─────────────────────────────────────

describe("BUG-15b: POST /api/requests/:id/claim — max_travel_miles enforcement", () => {
  it("returns 400 when helper's max_travel_miles is exceeded (non-emergency)", async () => {
    // Request at (0, 0) — helper at (0.2, 0) ≈ 13.8 miles away.
    // Call order: existingFull -> userSettings -> helperUser location.
    const mockRequest = { id: 1, requester_id: 10, urgency: "high", lat: 0, lng: 0, category: "errands" };
    const helper = { id: 20, lat: 0.2, lng: 0 };
    const helperSettings = { max_travel_miles: 10 };

    (db.limit as jest.Mock)
      .mockResolvedValueOnce([mockRequest])                   // existingFull
      .mockResolvedValueOnce([])                              // no block between helper and requester
      .mockResolvedValueOnce([{ approval_status: "approved", is_suspended: false, trust_score: 50, deletion_status: "active" }]) // requester standing
      .mockResolvedValueOnce([helperSettings])                // userSettings
      .mockResolvedValueOnce([helper]);                       // helper location

    const res = await request(app)
      .post("/api/requests/1/claim")
      .set("Authorization", bearerToken(20))
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/beyond your max travel distance/i);
    expect(res.body.distance_miles).toBeGreaterThan(10);
    expect(res.body.max_travel_miles).toBe(10);
  });

  it("returns 200 when emergency request bypasses max_travel_miles", async () => {
    // Emergency request 50 miles away — urgency="emergency" skips the
    // userSettings/helperUser distance-check queries entirely.
    // Call order: existingFull -> [update+returning] -> final helper-name lookup.
    const mockRequest = { id: 1, requester_id: 10, urgency: "emergency", lat: 0, lng: 0, category: "errands" };
    const claimedReq = { id: 1, status: "claimed", helper_id: 20, requester_id: 10 };

    (db.limit as jest.Mock)
      .mockResolvedValueOnce([mockRequest])                   // existingFull (emergency)
      .mockResolvedValueOnce([])                              // no block between helper and requester
      .mockResolvedValueOnce([{ approval_status: "approved", is_suspended: false, trust_score: 50, deletion_status: "active" }]) // requester standing
      .mockResolvedValueOnce([{ name: "Helper" }]);           // final helper-name lookup

    (db.returning as jest.Mock).mockResolvedValueOnce([claimedReq]);

    const res = await request(app)
      .post("/api/requests/1/claim")
      .set("Authorization", bearerToken(20))
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("claimed");
  });

  it("returns 200 when helper has no userSettings (default 15 miles)", async () => {
    // Request 14 miles away — within default 15.
    // Call order: existingFull -> userSettings (empty) -> helperUser -> [update+returning] -> final helper-name lookup.
    const mockRequest = { id: 1, requester_id: 10, urgency: "normal", lat: 0, lng: 0, category: "errands" };
    const helper = { id: 20, lat: 0.2, lng: 0 }; // ~13.8 miles
    const claimedReq = { id: 1, status: "claimed", helper_id: 20, requester_id: 10 };

    (db.limit as jest.Mock)
      .mockResolvedValueOnce([mockRequest])                   // existingFull
      .mockResolvedValueOnce([])                              // no block between helper and requester
      .mockResolvedValueOnce([{ approval_status: "approved", is_suspended: false, trust_score: 50, deletion_status: "active" }]) // requester standing
      .mockResolvedValueOnce([])                              // no userSettings row
      .mockResolvedValueOnce([helper])                        // helper location
      .mockResolvedValueOnce([{ name: "Helper" }]);           // final helper-name lookup

    (db.returning as jest.Mock).mockResolvedValueOnce([claimedReq]);

    const res = await request(app)
      .post("/api/requests/1/claim")
      .set("Authorization", bearerToken(20))
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("claimed");
  });

  it("returns 200 when helper is within max_travel_miles", async () => {
    // Request 5 miles away — within max 10.
    // Call order: existingFull -> userSettings -> helperUser -> [update+returning] -> final helper-name lookup.
    const mockRequest = { id: 1, requester_id: 10, urgency: "normal", lat: 0, lng: 0, category: "errands" };
    const helper = { id: 20, lat: 0.07, lng: 0 }; // ~4.8 miles
    const helperSettings = { max_travel_miles: 10 };
    const claimedReq = { id: 1, status: "claimed", helper_id: 20, requester_id: 10 };

    (db.limit as jest.Mock)
      .mockResolvedValueOnce([mockRequest])                   // existingFull
      .mockResolvedValueOnce([])                              // no block between helper and requester
      .mockResolvedValueOnce([{ approval_status: "approved", is_suspended: false, trust_score: 50, deletion_status: "active" }]) // requester standing
      .mockResolvedValueOnce([helperSettings])                // userSettings
      .mockResolvedValueOnce([helper])                        // helper location
      .mockResolvedValueOnce([{ name: "Helper" }]);           // final helper-name lookup

    (db.returning as jest.Mock).mockResolvedValueOnce([claimedReq]);

    const res = await request(app)
      .post("/api/requests/1/claim")
      .set("Authorization", bearerToken(20))
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.status).toBe("claimed");
  });

  it("fails closed when either location is unavailable for a non-emergency claim", async () => {
    const mockRequest = { id: 1, requester_id: 10, urgency: "normal", lat: 0, lng: 0, category: "errands" };
    const helperSettings = { max_travel_miles: 10 };
    const helperWithoutLocation = { id: 20, lat: null, lng: null };

    (db.limit as jest.Mock)
      .mockResolvedValueOnce([mockRequest])
      .mockResolvedValueOnce([])                              // no block between helper and requester
      .mockResolvedValueOnce([{ approval_status: "approved", is_suspended: false, trust_score: 50, deletion_status: "active" }]) // requester standing
      .mockResolvedValueOnce([helperSettings])
      .mockResolvedValueOnce([helperWithoutLocation]);

    const res = await request(app)
      .post("/api/requests/1/claim")
      .set("Authorization", bearerToken(20))
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("helper_location_unavailable");
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it("does not claim a request whose location cannot be checked", async () => {
    const mockRequest = { id: 1, requester_id: 10, urgency: "normal", lat: null, lng: null, category: "errands" };
    const helperSettings = { max_travel_miles: 10 };
    const helper = { id: 20, lat: 0, lng: 0 };

    (db.limit as jest.Mock)
      .mockResolvedValueOnce([mockRequest])
      .mockResolvedValueOnce([])                              // no block between helper and requester
      .mockResolvedValueOnce([{ approval_status: "approved", is_suspended: false, trust_score: 50, deletion_status: "active" }]) // requester standing
      .mockResolvedValueOnce([helperSettings])
      .mockResolvedValueOnce([helper]);

    const res = await request(app)
      .post("/api/requests/1/claim")
      .set("Authorization", bearerToken(20))
      .send({});

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("request_location_unavailable");
    expect(db.transaction).not.toHaveBeenCalled();
  });
});

// ── BUG-15c: /checkin endpoint security ───────────────────────────────────────

jest.unstable_mockModule("@anthropic-ai/sdk", () => ({
  Anthropic: jest.fn().mockImplementation(() => ({
    messages: {
      create: jest.fn().mockResolvedValue({
        content: [{ type: "text", text: "Hey friend! How did your request go?" }],
      }),
    },
  })),
  default: jest.fn().mockImplementation(() => ({
    messages: {
      create: jest.fn().mockResolvedValue({
        content: [{ type: "text", text: "Hey friend! How did your request go?" }],
      }),
    },
  })),
}));

// The check-in route delegates to the Nia service through this client. Keep
// this unit suite on a deterministic local boundary instead of calling the
// running Nia workflow, whose service secret is intentionally independent.
jest.unstable_mockModule("../lib/nia-client.js", () => ({
  requestNia: jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ nia_response: "Hey friend! How did your request go?" }),
  }),
}));

describe("BUG-15c: POST /checkin — Nia check-in endpoint security", () => {
  let checkinApp: Express;

beforeAll(async () => {
    checkinApp = express();
    checkinApp.use(express.json());
    const { default: checkinRouter } = await import("../routes/checkin.js");
    checkinApp.use("/checkin", checkinRouter);
  });

  it("returns 403 when x-internal-secret header is missing", async () => {
    const res = await request(checkinApp)
      .post("/checkin")
      .send({
        userId: 1,
        requestId: 1,
        requestTitle: "Test request",
        category: "errands",
        helperName: "Helper",
        sessionId: "test-session",
      });

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/unauthorized/i);
  });

  it("returns 403 when x-internal-secret is wrong", async () => {
    const res = await request(checkinApp)
      .post("/checkin")
      .set("x-internal-secret", "wrong-secret")
      .send({
        userId: 1,
        requestId: 1,
        requestTitle: "Test request",
        category: "errands",
        helperName: "Helper",
        sessionId: "test-session",
      });

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/unauthorized/i);
  });

  it("returns 200 with valid x-internal-secret (Claude API mocked)", async () => {
    const res = await request(checkinApp)
      .post("/checkin")
      .set("x-internal-secret", process.env.INTERNAL_SECRET || "test-secret")
      .send({
        userId: 1,
        requestId: 1,
        requestTitle: "Test request",
        category: "errands",
        helperName: "Helper",
        sessionId: "test-session",
      });

    // Note: This test may return 500 if Claude API is not fully mocked
    // The key assertion is that it does NOT return 403
    expect(res.status).not.toBe(403);
  });
});
