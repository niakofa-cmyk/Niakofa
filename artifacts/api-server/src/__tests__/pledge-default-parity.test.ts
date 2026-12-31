/**
 * Pledge Auto-Default Regression Tests
 *
 * Guards the single source of truth for pledge auto-defaults:
 * scheduler.ts::processPledgeDefaults (runs every 12 h via setInterval).
 *
 * Historical context: pledge-worker.ts previously contained an identical
 * Step 6 (auto-default) that ran via BullMQ daily. The duplication was safe
 * thanks to the atomic WHERE pledge_status='active' guard, but created drift
 * risk. Step 6 was removed from pledge-worker.ts; scheduler.ts is now the
 * sole owner of auto-default logic.
 *
 * What these tests verify:
 *   1. processPledgeDefaults exits cleanly when there are no overdue rows
 *   2. Calls db.update for each overdue pledge
 *   3. Skips the trust penalty when update returns 0 rows (concurrent race)
 *   4. pledge-worker.ts startPledgeWorker returns null without Redis
 *
 * NOTE: this suite runs under Jest's native ESM support
 * (--experimental-vm-modules). Under native ESM, `jest.mock()` does NOT
 * intercept dynamic `await import()` calls — only `jest.unstable_mockModule()`
 * does. All mocked modules are registered below BEFORE any dynamic import.
 */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

// ── Shared mutable state controlled per-test ──────────────────────────────────
let _overdueRows: unknown[] = [];
let _updateReturning: unknown[] = [];

// ── Mock builders ─────────────────────────────────────────────────────────────
// The scheduler's select chain ends with .where() (no .limit()).
// The scheduler's update chain ends with .where().returning().
//
// Strategy: make .where() return an object that:
//   a) resolves to _overdueRows when awaited (for select chains), AND
//   b) exposes a .returning() method (for update chains)
//
// We achieve (a) by making the returned object thenable.

function makeWhereResult(resolveValue: unknown[]) {
  const obj = {
    _value: resolveValue,
    returning: jest.fn(() => Promise.resolve(_updateReturning)),
    // Thenable — allows `await db.select().from().where()` to resolve to _overdueRows
    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      return Promise.resolve(this._value).then(resolve, reject);
    },
    catch(reject: (e: unknown) => unknown) {
      return Promise.resolve(this._value).catch(reject);
    },
    limit: jest.fn(() => Promise.resolve([])),
  };
  return obj;
}

// Track which .where() calls are select vs update via call count
let whereCallCount = 0;

// mockDb defined OUTSIDE the factory so:
//  1. beforeEach can reset individual methods
//  2. the factory closes over the same reference
const mockDb = {
  select:    jest.fn().mockReturnThis() as jest.Mock,
  update:    jest.fn().mockReturnThis() as jest.Mock,
  from:      jest.fn().mockReturnThis() as jest.Mock,
  set:       jest.fn().mockReturnThis() as jest.Mock,
  where:     jest.fn(() => {
    whereCallCount++;
    return makeWhereResult(whereCallCount === 1 ? _overdueRows : []);
  }) as jest.Mock,
};

jest.unstable_mockModule("@workspace/db", () => ({
  db: mockDb,
  exchangeSparksTable: { id: "id", author_user_id: "author_user_id", status: "status", draft_expires_at: "draft_expires_at" },
  requestsTable: {
    id: "id",
    payment_type: "payment_type",
    status: "status",
    pledge_status: "pledge_status",
    pledge_paid: "pledge_paid",
    pledge_amount: "pledge_amount",
    completed_at: "completed_at",
    hardship_requested_at: "hardship_requested_at",
    requester_id: "requester_id",
    title: "title",
  },
  usersTable: {
    id: "id",
    trust_score: "trust_score",
    goodwill_score: "goodwill_score",
    email: "email",
    name: "name",
  },
  communitiesTable: { id: "id", name: "name", target_reserve_amount: "target_reserve_amount" },
  communityPoolLedgerTable: { id: "id", amount: "amount", request_id: "request_id" },
  communityPoolFinancialEventsTable: {},
  poolPendingMinimumsTable: { id: "id", request_id: "request_id" },
  scheduledPaymentsTable: { id: "id", user_id: "user_id", status: "status" },
  userSettingsTable: {
    user_id: "user_id",
    notif_exchange_digest: "notif_exchange_digest",
    notif_optional_paused: "notif_optional_paused",
    exchange_digest_area: "exchange_digest_area",
    exchange_digest_timezone: "exchange_digest_timezone",
  },
  walletCashoutsTable: { id: "id", user_id: "user_id", status: "status" },
  // scheduler imports this for the payout auto-release worker (P3 slice 3).
  stripeAccountsTable: { id: "id", user_id: "user_id", payouts_enabled: "payouts_enabled", stripe_account_id: "stripe_account_id" },
  // scheduler imports these for the auto-release batch-starvation pre-filter.
  disputesTable: { id: "id", request_id: "request_id", status: "status", disputed_amount: "disputed_amount" },
  payoutOperationsTable: { id: "id", request_id: "request_id", helper_id: "helper_id", amount_cents: "amount_cents", state: "state" },
  paymentTransactionsTable: { id: "id", request_id: "request_id", state: "state" },
  transactionsTable: { id: "id", user_id: "user_id" },
  ratingsTable: { id: "id", request_id: "request_id", stars: "stars" },
  // scheduler imports these tables for expired Community Story cleanup.
  communityStoriesTable: { id: "id", expires_at: "expires_at", author_user_id: "author_user_id" },
  communityStoryMediaTable: { id: "id", story_id: "story_id", storage_key: "storage_key" },
  communityStoryWatchDailyTable: { story_id: "story_id", viewer_user_id: "viewer_user_id", play_day: "play_day" },
  communityStoryWatchEventKeysTable: { story_id: "story_id", viewer_user_id: "viewer_user_id", play_day: "play_day" },
  mediaAssetsTable: { id: "id", context_kind: "context_kind", context_id: "context_id", status: "status" },
  mediaProcessingJobsTable: { id: "id", media_asset_id: "media_asset_id", job_type: "job_type", status: "status" },
  // scheduler's notification helper imports this table from @workspace/db.
  // Keep the native-ESM mock contract aligned with the real package exports.
  messageNotificationsTable: { id: "id", user_id: "user_id", actor_user_id: "actor_user_id", type: "type", title: "title", body: "body", created_at: "created_at" },
  directMessageBlocksTable: { blocker_id: "blocker_id", blocked_id: "blocked_id" },
  exchangeListingsTable: {
    id: "id",
    status: "status",
    updated_at: "updated_at",
  },
  exchangePickupRequestsTable: {
    id: "id",
    listing_id: "listing_id",
    buyer_id: "buyer_id",
    status: "status",
    coordination_expires_at: "coordination_expires_at",
    expiry_notified_at: "expiry_notified_at",
  },
  exchangeDigestDeliveriesTable: {
    id: "id",
    user_id: "user_id",
    week_key: "week_key",
    listing_count: "listing_count",
    sent_at: "sent_at",
    delivered: "delivered",
  },
}));

jest.unstable_mockModule("drizzle-orm", () => ({
  // Plain functions, not jest.fn: beforeEach resetAllMocks() would wipe
  // jest.fn implementations, and tests inspect the eq/and shapes below.
  eq:     (_col: unknown, val: unknown) => ({ eq: { _col, val } }),
  and:    (...args: unknown[]) => ({ and: args }),
  or:     (...args: unknown[]) => ({ or: args }),
  sql:    Object.assign((s: unknown) => s, {
    raw: (s: unknown) => s,
  }),
  isNull:     jest.fn((col: unknown) => ({ isNull: col })),
  isNotNull:  jest.fn((col: unknown) => ({ isNotNull: col })),
  lte:    jest.fn((_col: unknown, val: unknown) => ({ lte: { _col, val } })),
  lt:     jest.fn((_col: unknown, val: unknown) => ({ lt: { _col, val } })),
  gte:    jest.fn((_col: unknown, val: unknown) => ({ gte: { _col, val } })),
  gt:     jest.fn((_col: unknown, val: unknown) => ({ gt: { _col, val } })),
  ne:     jest.fn((_col: unknown, val: unknown) => ({ ne: { _col, val } })),
  asc:    jest.fn((col: unknown) => ({ asc: col })),
  desc:   jest.fn((col: unknown) => ({ desc: col })),
  inArray:    jest.fn(),
  notInArray: jest.fn(),
  not:        jest.fn(),
}));

jest.unstable_mockModule("../lib/queue.js", () => ({
  getRedisConnection: jest.fn().mockReturnValue(null),
  isRedisConfigured: jest.fn().mockReturnValue(false),
  getRedisUrlStatus: jest.fn().mockReturnValue("not_set"),
  QUEUE: { PLEDGE_RECONCILIATION: "pledge-reconciliation" },
  pledgeQueue: null,
}));

jest.unstable_mockModule("../routes/push.js", () => ({
  sendPushToUser: jest.fn().mockResolvedValue(undefined),
  sendPushToNearbyHelpers: jest.fn().mockResolvedValue(undefined),
  sendPushToAllHelpers: jest.fn().mockResolvedValue(undefined),
  sendPushToUsers: jest.fn().mockResolvedValue(undefined),
  default: { get: jest.fn(), post: jest.fn(), use: jest.fn() },
}));

jest.unstable_mockModule("../lib/mailer.js", () => ({
  sendAlertEmail: jest.fn().mockResolvedValue(undefined),
  sendReceipt: jest.fn().mockResolvedValue(undefined),
}));

jest.unstable_mockModule("../lib/logger.js", () => ({
  logger: {
    info:  jest.fn(),
    warn:  jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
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

// ── Helpers ───────────────────────────────────────────────────────────────────

function overdueRow(overrides: Record<string, unknown> = {}) {
  const ninetyOneDaysAgo = new Date(Date.now() - 91 * 24 * 60 * 60 * 1000);
  return {
    id: 1,
    requester_id: 42,
    completed_at: ninetyOneDaysAgo,
    pledge_status: "active",
    pledge_paid: 0,
    pledge_amount: 50,
    hardship_requested_at: null,
    title: "Help moving furniture",
    ...overrides,
  };
}

// ── Test setup ────────────────────────────────────────────────────────────────

beforeEach(() => {
  jest.resetAllMocks();
  whereCallCount = 0;
  _overdueRows = [];
  _updateReturning = [{ id: 1 }];

  // Re-wire chain to return mockDb for select/update steps
  mockDb.select.mockReturnValue(mockDb);
  mockDb.update.mockReturnValue(mockDb);
  mockDb.from.mockReturnValue(mockDb);
  mockDb.set.mockReturnValue(mockDb);
  // Reset where to default implementation
  mockDb.where.mockImplementation(() => {
    whereCallCount++;
    return makeWhereResult(whereCallCount === 1 ? _overdueRows : []);
  });
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe("processPledgeDefaults (scheduler.ts — sole auto-default owner)", () => {
  it("exits cleanly when there are no overdue pledges", async () => {
    _overdueRows = [];
    const { processPledgeDefaults } = await import("../lib/scheduler.js");
    await expect(processPledgeDefaults()).resolves.not.toThrow();
    // No update should run — the function short-circuits at overdue.length === 0
    expect(mockDb.update).not.toHaveBeenCalled();
  });

  it("calls db.update for an overdue pledge", async () => {
    _overdueRows = [overdueRow()];
    _updateReturning = [{ id: 1 }]; // update wins the atomic race

    const { processPledgeDefaults } = await import("../lib/scheduler.js");
    await processPledgeDefaults();

    // Should have called update at least once (pledge_status → 'defaulted')
    expect(mockDb.update).toHaveBeenCalled();
  });

  it("skips trust penalty when update returns 0 rows (concurrent worker won the race)", async () => {
    _overdueRows = [overdueRow()];
    _updateReturning = []; // another instance already defaulted this row

    // Track usersTable update calls by checking if update was called on usersTable
    // (second call to update should NOT happen because updated.length === 0 → continue)
    let updateCallCount = 0;
    mockDb.update.mockImplementation(() => {
      updateCallCount++;
      return mockDb;
    });

    const { processPledgeDefaults } = await import("../lib/scheduler.js");
    await processPledgeDefaults();

    // First update = requestsTable (pledge_status)
    // If idempotency guard works, NO second update (usersTable trust penalty) should run
    expect(updateCallCount).toBe(1);
  });

  it("re-checks full eligibility in the atomic update, not just pledge_status", async () => {
    _overdueRows = [overdueRow()];
    _updateReturning = [{ id: 1 }];

    const { processPledgeDefaults } = await import("../lib/scheduler.js");
    await processPledgeDefaults();

    // where() calls: 1st = eligibility scan, 2nd = atomic default update.
    // A pledge repaid in full or put into hardship review after the scan
    // must not default, so the update must carry every eligibility
    // condition (payment_type/status eqs + unpaid/hardship/age sql guards),
    // not only id + pledge_status='active'.
    const updateWhere = (mockDb.where.mock.calls[1] as unknown[])[0] as {
      and: unknown[];
    };
    expect(updateWhere.and.length).toBeGreaterThanOrEqual(8);
    expect(updateWhere.and).toContainEqual({
      eq: { _col: "payment_type", val: "pay_it_forward" },
    });
    expect(updateWhere.and).toContainEqual({
      eq: { _col: "status", val: "completed" },
    });
    expect(updateWhere.and).toContainEqual({
      eq: { _col: "pledge_status", val: "active" },
    });
  });

  it("processes multiple overdue rows without throwing", async () => {
    _overdueRows = [
      overdueRow({ id: 1, requester_id: 10 }),
      overdueRow({ id: 2, requester_id: 11 }),
    ];

    // First row: update wins (returns row). Second: also wins.
    _updateReturning = [{ id: 1 }];

    // Allow multiple where() calls — first one = select, subsequent = update chains
    let wc = 0;
    mockDb.where.mockImplementation(() => {
      wc++;
      return makeWhereResult(wc === 1 ? _overdueRows : [{ id: wc }]);
    });

    const { processPledgeDefaults } = await import("../lib/scheduler.js");
    await expect(processPledgeDefaults()).resolves.not.toThrow();
  });
});

describe("pledge-worker.ts Step 6 — removed (auto-default is now scheduler.ts only)", () => {
  it("startPledgeWorker returns null when Redis is not configured", async () => {
    const { startPledgeWorker } = await import("../workers/pledge-worker.js");
    const result = await startPledgeWorker();
    // Redis mock returns null → worker cannot start → returns null gracefully
    expect(result).toBeNull();
  });
});
