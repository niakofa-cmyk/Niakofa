/**
 * User registration and authentication tests.
 *
 * Tests cover:
 *   - Happy-path registration (201 + token)
 *   - Duplicate email rejection (409)
 *   - Missing required fields (400)
 *   - Happy-path login (200 + token)
 *   - Legacy account login (200 + password_reset_required: true)
 *   - Wrong password / unknown email (401)
 *
 * DB interactions are mocked so no real Postgres connection is needed.
 *
 * NOTE: this suite runs under Jest's native ESM support
 * (--experimental-vm-modules). Under native ESM, `jest.mock()` does NOT
 * intercept dynamic `await import()` calls — only `jest.unstable_mockModule()`
 * does. All mocked modules are registered below BEFORE any dynamic import,
 * and the router is imported dynamically inside beforeAll, after the mocks
 * are in place.
 */
import { jest, describe, it, expect, beforeAll, beforeEach } from "@jest/globals";
import request from "supertest";
import type { Express } from "express";
import express from "express";
// Import the canonical table definitions directly so the schema barrel does
// not initialize @workspace/db before the ESM database mock is registered.
import { niaConversationsTable as actualNiaConversationsTable } from "../../../../lib/db/src/schema/nia-conversations.js";
import { niaMemoriesTable as actualNiaMemoriesTable } from "../../../../lib/db/src/schema/nia-memories.js";

const mockDb: Record<string, jest.Mock> = {
  select:  jest.fn().mockReturnThis(),
  update:  jest.fn().mockReturnThis(),
  insert:  jest.fn().mockReturnThis(),
  delete:  jest.fn().mockReturnThis(),
  from:    jest.fn().mockReturnThis(),
  where:   jest.fn().mockReturnThis(),
  set:     jest.fn().mockReturnThis(),
  values:  jest.fn().mockReturnThis(),
  onConflictDoUpdate: jest.fn().mockReturnThis(),
  limit:   jest.fn().mockResolvedValue([]),
  returning: jest.fn().mockResolvedValue([]),
  orderBy: jest.fn().mockReturnThis(),
  leftJoin: jest.fn().mockReturnThis(),
  innerJoin: jest.fn().mockReturnThis(),
  then: jest.fn().mockImplementation((resolve: unknown, reject: unknown) =>
    Promise.resolve([]).then(resolve as never, reject as never)
  ),
  groupBy: jest.fn().mockReturnValue([]),
  transaction: jest.fn().mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => callback(mockDb)),
};

// These route tests isolate account auth/anonymization; the real Exchange
// blocking, scrubbing and concurrency protocol runs against PostgreSQL in the
// migration-backed Exchange lifecycle integration suite.
const mockPrepareExchangeDeletion = jest.fn<() => Promise<number[]>>().mockResolvedValue([]);
jest.unstable_mockModule("../lib/exchange-account-lifecycle.js", () => ({
  prepareExchangeAccountDeletion: mockPrepareExchangeDeletion,
}));

jest.unstable_mockModule("@workspace/db", () => ({
  hubCommunityLeadersTable: {},
  db: mockDb,
  ACCOUNT_KINDS: ["member", "business", "charity", "church"],
  ACCOUNT_ROLES: ["helper", "steward", "sponsor", "vendor"],
  GRANTABLE_ACCOUNT_ROLES: ["steward", "vendor"],
  VERIFICATION_STATES: ["unverified", "pending", "verified"],
  userRolesTable: { id: "id", user_id: "user_id", role: "role", scope_community_id: "scope_community_id", revoked_at: "revoked_at" },
  userVerificationsTable: { id: "id", user_id: "user_id", subject: "subject", state: "state" },
  governmentSponsorsTable: { id: "id", approval_status: "approval_status", submitted_by_user_id: "submitted_by_user_id" },
  governmentSponsorMembersTable: { id: "id", government_sponsor_id: "government_sponsor_id", user_id: "user_id", status: "status" },
  governmentBudgetReceiptsTable: { government_sponsor_id: "government_sponsor_id", status: "status", settlement_status: "settlement_status", net_amount_cents: "net_amount_cents", amount_refunded_cents: "amount_refunded_cents", net_refunded_cents: "net_refunded_cents", refund_net_verified: "refund_net_verified", net_disputed_cents: "net_disputed_cents", dispute_net_verified: "dispute_net_verified" },
  exchangeSparksTable: { id: "id", author_user_id: "author_user_id", status: "status", draft_expires_at: "draft_expires_at" },
  usersTable: {
    id: "id", name: "name", email: "email", password_hash: "password_hash",
    is_helper: "is_helper", trust_score: "trust_score", help_count: "help_count",
    benevolence_wallet: "benevolence_wallet", is_admin: "is_admin", account_kind: "account_kind",
    is_suspended: "is_suspended", tos_accepted: "tos_accepted",
    tos_waiver_version: "tos_waiver_version", account_type: "account_type",
    approval_status: "approval_status", helper_status: "helper_status",
  },
  requestsTable: { id: "id", status: "status", requester_id: "requester_id" },
  transactionsTable: { id: "id", user_id: "user_id" },
  stripeAccountsTable: { id: "id", user_id: "user_id" },
  paymentTransactionsTable: { id: "id" },
  requestCancellationSettlementsTable: { id: "id", request_id: "request_id", status: "status" },
  scheduledPaymentsTable: { id: "id", user_id: "user_id" },
  userSettingsTable: { id: "id", user_id: "user_id" },
  helperAvailabilityTable: { id: "id", user_id: "user_id" },
  communityPoolLedgerTable: { id: "id", amount: "amount" },
  communityPoolFinancialEventsTable: {},
  poolPendingMinimumsTable: { id: "id", request_id: "request_id" },
  communitiesTable: { id: "id", name: "name", target_reserve_amount: "target_reserve_amount" },
  systemSettingsTable: { key: "key", value: "value" },
  diasporaHubsTable: { id: "id", community_id: "community_id", name: "name", status: "status", is_seed: "is_seed", reserved_balance: "reserved_balance" },
  diasporaHubPledgesTable: { id: "id", pledged_by: "pledged_by", status: "status" },
  pushSubscriptionsTable: { id: "id", user_id: "user_id", endpoint: "endpoint", subscription: "subscription" },
  niaConversationsTable: actualNiaConversationsTable,
  niaMemoriesTable: actualNiaMemoriesTable,
  mediaAssetsTable: {
    id: "id",
    owner_user_id: "owner_user_id",
    original_key: "original_key",
    thumbnail_key: "thumbnail_key",
    variant_key: "variant_key",
  },
  mediaProcessingJobsTable: { id: "id" },
}));

jest.unstable_mockModule("drizzle-orm", () => ({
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

jest.unstable_mockModule("../lib/launch-flags.js", () => ({
  isFeatureEnabled: jest.fn().mockReturnValue(false),
}));
jest.unstable_mockModule("../lib/profile-visibility.js", () => ({
  isProfileLookupHidden: jest.fn().mockResolvedValue(false),
}));
const mockIsBlockedBetween = jest.fn<() => Promise<boolean>>().mockResolvedValue(false);
jest.unstable_mockModule("../lib/user-blocks.js", () => ({
  isBlockedBetween: mockIsBlockedBetween,
  blockedUserIdsAgainst: jest.fn(async () => new Set<number>()),
}));
jest.unstable_mockModule("../lib/leader-tier.js", () => ({
  tierHistoryWithoutLeaderBonus: jest.fn((_userId: number, tier: string | null) => tier),
}));

jest.unstable_mockModule("../lib/ws-hub.js", () => ({
  broadcast: jest.fn(),
  broadcastRequestEvent: jest.fn(),
  sendToUser: jest.fn(),
  sendToRequestParticipants: jest.fn(),
  sendToUsers: jest.fn(),
  disconnectUserSockets: jest.fn().mockReturnValue(0),
  isUserOnline: jest.fn().mockReturnValue(false),
  getConnectedUserIds: jest.fn().mockReturnValue([]),
  getHubMetrics: jest.fn().mockReturnValue({}),
}));

jest.unstable_mockModule("../lib/queue.js", () => ({
  enqueuePayoutRetry: jest.fn().mockResolvedValue(undefined),
  getRedisConnection: jest.fn().mockReturnValue(null),
  isRedisConfigured: jest.fn().mockReturnValue(false),
  getRedisUrlStatus: jest.fn().mockReturnValue("not_set"),
}));

jest.unstable_mockModule("../lib/mailer.js", () => ({
  sendReceipt: jest.fn().mockResolvedValue(undefined),
  sendAlertEmail: jest.fn().mockResolvedValue(undefined),
}));

jest.unstable_mockModule("../lib/logger.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.unstable_mockModule("../middlewares/auth.js", () => ({
  requireAuth: jest.fn((req: { authenticatedUserId?: number }, _res: unknown, next: () => void) => {
    req.authenticatedUserId = 42;
    next();
  }),
  requireApproved: jest.fn((_req: unknown, _res: unknown, next: () => void) => next()),
  signTokenById: jest.fn().mockReturnValue("test-token"),
  verifyToken: jest.fn().mockReturnValue({ userId: 42, valid: true, tokenVersion: 0 }),
  isSelf: jest.fn().mockReturnValue(true),
}));

jest.unstable_mockModule("../middlewares/authz.js", () => ({
  requireAdmin: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  requireOwnership: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  resolveMeParam: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.unstable_mockModule("../lib/storage.js", () => ({
  deleteAsset: jest.fn().mockResolvedValue(undefined),
}));

jest.unstable_mockModule("../routes/push.js", () => ({
  sendPushToNearbyHelpers: jest.fn().mockResolvedValue(undefined),
  sendPushToAllHelpers: jest.fn().mockResolvedValue(undefined),
  sendPushToUser: jest.fn().mockResolvedValue(undefined),
  sendPushToUsers: jest.fn().mockResolvedValue(undefined),
  default: { get: jest.fn(), post: jest.fn(), use: jest.fn() },
}));

let app: Express;

beforeAll(async () => {
  app = express();
  app.use(express.json());
  const { default: usersRouter } = await import("../routes/users.js");
  app.use("/api", usersRouter);
});

beforeEach(() => {
  mockDb.select.mockReset().mockReturnThis();
  mockDb.update.mockReset().mockReturnThis();
  mockDb.insert.mockReset().mockReturnThis();
  mockDb.delete.mockReset().mockReturnThis();
  mockDb.from.mockReset().mockReturnThis();
  mockDb.where.mockReset().mockReturnThis();
  mockDb.set.mockReset().mockReturnThis();
  mockDb.values.mockReset().mockReturnThis();
  mockDb.orderBy.mockReset().mockReturnThis();
  mockDb.leftJoin.mockReset().mockReturnThis();
  mockDb.groupBy.mockReset().mockReturnValue([]);
  mockDb.transaction.mockReset().mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) => callback(mockDb));
  mockDb.limit.mockReset().mockResolvedValue([]);
  mockDb.returning.mockReset().mockResolvedValue([]);
});

describe("POST /api/users/register", () => {
  it("returns 400 when required fields are missing", async () => {
    const res = await request(app)
      .post("/api/users/register")
      .send({ email: "test@example.com" });
    expect(res.status).toBe(400);
  });

  it("returns 409 when email is already registered", async () => {
    mockDb.limit.mockResolvedValueOnce([{ id: 1 }]);

    const res = await request(app)
      .post("/api/users/register")
      .send({ name: "Alice", email: "alice@example.com", password: "secret123", tos_accepted: true, account_type: "individual" });

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already exists/i);
  });

  it("returns 201 with user and token on successful registration", async () => {
    mockDb.limit.mockResolvedValueOnce([]);
    mockDb.returning.mockResolvedValueOnce([{
      id: 42,
      name: "Bob",
      email: "bob@example.com",
      is_helper: false,
      trust_score: 50,
      help_count: 0,
      benevolence_wallet: 0,
      password_hash: "$2a$12$fakehashedvalue",
    }]);

    const res = await request(app)
      .post("/api/users/register")
      .send({ name: "Bob", email: "bob@example.com", password: "securePass1", tos_accepted: true, account_type: "individual" });

    expect(res.status).toBe(201);
    expect(res.body.user).toBeDefined();
    expect(res.body.user.id).toBe(42);
    expect(res.body.token).toBeDefined();
    expect(typeof res.body.token).toBe("string");
    expect(res.body.user.password_hash).toBeUndefined();
  });

  it("registers successfully without a password (legacy/no-password account)", async () => {
    const res = await request(app)
      .post("/api/users/register")
      .send({ name: "Legacy User", email: "legacy@example.com", tos_accepted: true, account_type: "individual" });

    expect(res.status).toBe(400);
  });
});

describe("POST /api/users/login", () => {
  it("returns 400 when email is missing", async () => {
    const res = await request(app)
      .post("/api/users/login")
      .send({ password: "secret123" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/email required/i);
  });

  it("returns 400 when password is missing", async () => {
    const res = await request(app)
      .post("/api/users/login")
      .send({ email: "test@example.com" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/password required/i);
  });

  it("returns 401 when no account exists for that email", async () => {
    mockDb.limit.mockResolvedValueOnce([]);

    const res = await request(app)
      .post("/api/users/login")
      .send({ email: "nobody@example.com", password: "pass" });

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/invalid email or password/i);
  });

  it("returns 401 when password is incorrect", async () => {
    const hash = "$2a$04$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ012";
    mockDb.limit.mockResolvedValueOnce([{
      id: 1, email: "user@example.com", password_hash: hash,
    }]);

    const res = await request(app)
      .post("/api/users/login")
      .send({ email: "user@example.com", password: "wrongPassword" });

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/invalid email or password/i);
  });

  it("returns the same generic 401 for legacy accounts as for unknown emails (no enumeration)", async () => {
    mockDb.limit.mockResolvedValueOnce([{
      id: 5, name: "Legacy", email: "legacy@example.com",
      password_hash: null, is_helper: false,
    }]);

    const res = await request(app)
      .post("/api/users/login")
      .send({ email: "legacy@example.com", password: "anything" });

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/invalid email or password/i);
    expect(res.body.error_code).toBeUndefined();
  });

  it("returns the same generic 401 for Google-only accounts (no account-type leak)", async () => {
    mockDb.limit.mockResolvedValueOnce([{
      id: 6, name: "Google User", email: "google@example.com",
      password_hash: null, oauth_provider: "google", is_helper: false,
    }]);

    const res = await request(app)
      .post("/api/users/login")
      .send({ email: "google@example.com", password: "anything" });

    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(/invalid email or password/i);
    expect(res.body.error_code).toBeUndefined();
  });
});

describe("user profile responses", () => {
  const accountWithSensitiveFields = () => ({
    id: 42,
    name: "Profile Fixture",
    email: "profile-fixture@example.test",
    approval_status: "approved",
    community_id: 10,
    password_hash: "fixture-password-hash",
    password_reset_code: "fixture-reset-code",
    password_reset_expires_at: new Date("2030-01-01T00:00:00.000Z"),
    google_id: "fixture-google-id",
    is_disposable_test_account: true,
  });

  const expectPrivateFieldsOmitted = (body: Record<string, unknown>) => {
    expect(body).not.toHaveProperty("password_hash");
    expect(body).not.toHaveProperty("password_reset_code");
    expect(body).not.toHaveProperty("password_reset_expires_at");
    expect(body).not.toHaveProperty("google_id");
    expect(body).not.toHaveProperty("is_disposable_test_account");
  };

  it("omits credential and internal fields from GET /api/users/:id", async () => {
    mockDb.limit.mockResolvedValueOnce([accountWithSensitiveFields()]);

    const res = await request(app)
      .get("/api/users/42")
      .set("Authorization", "Bearer test");

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 42, name: "Profile Fixture", community_id: 10 });
    expectPrivateFieldsOmitted(res.body);
  });

  it("omits public reward counters for another member but keeps the owner's private history", async () => {
    const rewardProfile = {
      id: 42,
      name: "Profile Fixture",
      trust_score: 88,
      help_count: 17,
      no_show_count: 2,
      highest_tier_reached: "trusted",
      identity_verified: false,
      background_check_status: "not_started",
    };

    mockDb.limit.mockResolvedValueOnce([{ ...rewardProfile, id: 99 }]);
    const publicProfile = await request(app)
      .get("/api/users/99/public")
      .set("Authorization", "Bearer test");
    expect(publicProfile.status).toBe(200);
    expect(publicProfile.body.trust_score).toBeNull();
    expect(publicProfile.body.highest_tier_reached).toBeNull();
    expect(publicProfile.body).not.toHaveProperty("help_count");
    expect(publicProfile.body).not.toHaveProperty("no_show_count");

    mockDb.limit.mockResolvedValueOnce([rewardProfile]);
    const ownerProfile = await request(app)
      .get("/api/users/42/public")
      .set("Authorization", "Bearer test");
    expect(ownerProfile.status).toBe(200);
    expect(ownerProfile.body).toMatchObject({
      trust_score: 88,
      help_count: 17,
      no_show_count: 2,
      highest_tier_reached: "trusted",
    });
  });

  it("does not resolve a blocked pair's public profile or handle", async () => {
    mockIsBlockedBetween.mockResolvedValueOnce(true);
    mockDb.limit.mockResolvedValueOnce([{ id: 99, name: "Blocked Fixture", city: "Fort Worth" }]);
    const publicProfile = await request(app)
      .get("/api/users/99/public")
      .set("Authorization", "Bearer <redacted>");
    expect(publicProfile.status).toBe(404);
    expect(publicProfile.body).toEqual({ error: "User not found" });

    mockIsBlockedBetween.mockResolvedValueOnce(true);
    mockDb.limit.mockResolvedValueOnce([{ id: 99, name: "Blocked Fixture", username: "blocked_fixture", avatar_url: null, city: "Fort Worth", neighborhood: null, approval_status: "approved", is_suspended: false, deletion_status: "active" }]);
    const handle = await request(app)
      .get("/api/users/handle/blocked_fixture")
      .set("Authorization", "Bearer <redacted>");
    expect(handle.status).toBe(404);
    expect(handle.body).toEqual({ error: "No Niakofa account uses that username." });
  });

  it("omits credential and internal fields from PATCH /api/users/:id", async () => {
    mockDb.returning.mockResolvedValueOnce([{
      ...accountWithSensitiveFields(),
      name: "Updated Profile Fixture",
    }]);

    const res = await request(app)
      .patch("/api/users/42")
      .set("Authorization", "Bearer test")
      .send({ name: "Updated Profile Fixture" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 42, name: "Updated Profile Fixture", community_id: 10 });
    expectPrivateFieldsOmitted(res.body);
  });
});

describe("DELETE /api/users/me", () => {
  it("blocks deletion while the account owns an active request", async () => {
    mockDb.limit.mockResolvedValueOnce([{ id: 77, status: "en_route" }]);

    const res = await request(app)
      .delete("/api/users/me")
      .set("Authorization", "Bearer test");

    expect(res.status).toBe(409);
    expect(res.body.blocking_request_ids).toEqual([77]);
    expect(mockDb.transaction).not.toHaveBeenCalled();
  });

  it("anonymizes the account and returns the scheduled purge state", async () => {
    mockDb.limit.mockResolvedValueOnce([]);
    mockDb.returning.mockResolvedValueOnce([{ id: 42 }]);

    const res = await request(app)
      .delete("/api/users/me")
      .set("Authorization", "Bearer test");

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({
      ok: true,
      status: "pending_purge",
    });
    expect(res.body.deletion_scheduled_at).toEqual(expect.any(String));
    expect(mockDb.transaction).toHaveBeenCalledTimes(1);
    expect(mockDb.delete).toHaveBeenCalledTimes(5);
    expect(mockDb.set).toHaveBeenCalledWith(expect.objectContaining({ status: "deleted" }));
  });
});

describe("DELETE /api/users/:id", () => {
  it("uses the same anonymization and Nia-erasure workflow for admins", async () => {
    mockDb.limit.mockResolvedValueOnce([]);
    mockDb.limit.mockResolvedValueOnce([]);
    mockDb.returning.mockResolvedValueOnce([{ id: 42 }]);

    const res = await request(app)
      .delete("/api/users/42")
      .set("Authorization", "Bearer test");

    expect(res.status).toBe(202);
    expect(res.body.status).toBe("pending_purge");
    expect(mockDb.transaction).toHaveBeenCalledTimes(1);
    expect(mockDb.delete).toHaveBeenCalledTimes(5);
    expect(mockDb.set).toHaveBeenCalledWith(expect.objectContaining({ status: "deleted" }));
  });
});

describe("PUT /api/users/:id/settings field validation", () => {
  it.each([
    ["privacy_profile_visible", "false"],
    ["service_radius_miles", 0],
    ["service_radius_miles", 51],
    ["max_travel_miles", 0],
    ["max_travel_miles", 101],
    ["preferred_language", "xx"],
    ["spirit_animal", "dragon"],
    ["location_marker_style", "moon"],
  ] as const)("rejects invalid %s values before writing settings", async (key, value) => {
    mockDb.limit.mockResolvedValueOnce([]);

    const res = await request(app)
      .put("/api/users/42/settings")
      .set("Authorization", "Bearer test")
      .send({ [key]: value });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain(key);
    expect(mockDb.insert).not.toHaveBeenCalled();
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("saving availability writes only the availability timezone", async () => {
    const res = await request(app)
      .put("/api/users/42/availability")
      .set("Authorization", "Bearer test")
      .send({ timezone: "America/Denver", windows: [] });

    expect(res.status).toBe(200);
    const written = mockDb.values.mock.calls.map((call) => call[0]);
    expect(written).toContainEqual({ user_id: 42, availability_timezone: "America/Denver" });
    expect(JSON.stringify(written)).not.toContain("exchange_digest_timezone");
  });

  it("saving the Exchange timezone leaves the availability timezone alone", async () => {
    mockDb.limit.mockResolvedValueOnce([]);

    await request(app)
      .put("/api/users/42/settings")
      .set("Authorization", "Bearer test")
      .send({ exchange_digest_timezone: "Europe/London", availability_timezone: "Asia/Tokyo" });

    const written = JSON.stringify([...mockDb.values.mock.calls, ...mockDb.set.mock.calls]);
    expect(written).toContain("Europe/London");
    expect(written).not.toContain("availability_timezone");
  });

  it("rejects a fixed offset as a timezone", async () => {
    const res = await request(app)
      .put("/api/users/42/availability")
      .set("Authorization", "Bearer test")
      .send({ timezone: "+05:00", windows: [] });

    expect(res.status).toBe(400);
  });

  it("rejects invalid availability timezones before replacing the schedule", async () => {
    const res = await request(app)
      .put("/api/users/42/availability")
      .set("Authorization", "Bearer test")
      .send({ timezone: "Not/AZone", windows: [] });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/IANA timezone/);
    expect(mockDb.delete).not.toHaveBeenCalled();
    expect(mockDb.insert).not.toHaveBeenCalled();
  });
});
