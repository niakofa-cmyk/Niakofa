/**
 * Per-county guaranteed-minimum wage payout tests.
 *
 * Verifies the county livable-wage override actually changes the dollar
 * amount a helper is paid — not just that the DB column exists.
 *
 * Resolution order under test (community-pool.ts):
 *   getHourlyMinimumRate(communityId):
 *     1. communities.hourly_rate for communityId, if set and > 0
 *     2. system_settings.pool_minimum_hourly_rate (global default)
 *     3. hard-coded $15/hr fallback
 *   getGuaranteedMinimum(estimatedHours):
 *     floor = max(flatFloor, estimatedHours * GLOBAL hourlyRate)
 *     (adopted 2026-12-30: no tier multiplier, no county override,
 *      no pool-health ratio \u2014 the floor never depends on the helper)
 *
 * NOTE: this suite runs under Jest's native ESM support
 * (--experimental-vm-modules). See lifecycle.test.ts for the rationale on
 * why jest.unstable_mockModule (not jest.mock) is required here.
 */
import { jest, describe, it, expect, beforeAll, beforeEach } from "@jest/globals";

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
    transaction: jest.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => cb(mockDb)),
    then: jest.fn().mockImplementation((resolve: unknown, reject: unknown) =>
      Promise.resolve([]).then(resolve, reject)
    ),
  };
  (mockDb.limit as jest.Mock).mockImplementation(() => Promise.resolve([]));
  (mockDb.returning as jest.Mock).mockImplementation(() => Promise.resolve([]));

  return {
  hubCommunityLeadersTable: {},
    db: mockDb,
    communitiesTable: { id: "id", name: "name", hourly_rate: "hourly_rate", target_reserve_amount: "target_reserve_amount" },
    systemSettingsTable: { key: "key", value: "value" },
    usersTable: {
      id: "id", community_id: "community_id", trust_score: "trust_score",
      help_count: "help_count", highest_tier_reached: "highest_tier_reached",
    },
    communityPoolLedgerTable: { id: "id", amount: "amount", community_id: "community_id" },
    communityPoolFinancialEventsTable: {},
    poolPendingMinimumsTable: { id: "id" },
    transactionsTable: { id: "id" },
    requestsTable: { id: "id", status: "status", payment_type: "payment_type", hub_id: "hub_id", requester_id: "requester_id" },
    requestCancellationSettlementsTable: { id: "id", request_id: "request_id", status: "status" },
    diasporaHubsTable: { id: "id" },
  };
});

jest.unstable_mockModule("drizzle-orm", () => ({
  eq: jest.fn(),
  and: jest.fn(),
  or: jest.fn(),
  sql: jest.fn((strings: TemplateStringsArray, ...vals: unknown[]) => ({ strings, vals })),
  asc: jest.fn(),
  inArray: jest.fn(),
  ne: jest.fn(),
}));

jest.unstable_mockModule("../lib/ws-hub.js", () => ({
  broadcast: jest.fn(),
}));

let db: unknown;
let getHourlyMinimumRate: (communityId?: number | null) => Promise<number>;
let getGuaranteedMinimum: (estimatedHours?: number | null, category?: string | null) => Promise<number>;
let getCategoryFloorMultiplier: (category?: string | null) => number;
let resolveCompletionFloor: (locked: number | null | undefined, live: number) => number;

beforeAll(async () => {
  ({ db } = await import("@workspace/db"));
  ({ getHourlyMinimumRate, getGuaranteedMinimum, getCategoryFloorMultiplier, resolveCompletionFloor } = await import("../lib/community-pool.js"));
});

beforeEach(() => {
  (db.select as jest.Mock).mockReset().mockReturnThis();
  (db.from as jest.Mock).mockReset().mockReturnThis();
  (db.where as jest.Mock).mockReset().mockReturnThis();
  (db.limit as jest.Mock).mockReset().mockImplementation(() => Promise.resolve([]));
  (db.then as jest.Mock).mockReset().mockImplementation((resolve: unknown, reject: unknown) =>
    Promise.resolve([]).then(resolve, reject)
  );
});

describe("getHourlyMinimumRate — per-county resolution", () => {
  it("uses the county's own hourly_rate when set and > 0", async () => {
    (db.limit as jest.Mock).mockImplementationOnce(() => Promise.resolve([{ hourly_rate: 22.5 }]));
    const rate = await getHourlyMinimumRate(7);
    expect(rate).toBe(22.5);
  });

  it("falls back to the global system setting when the county has no override", async () => {
    (db.limit as jest.Mock)
      .mockImplementationOnce(() => Promise.resolve([{ hourly_rate: null }])) // community row, no override
      .mockImplementationOnce(() => Promise.resolve([{ value: "18" }])); // global setting
    const rate = await getHourlyMinimumRate(7);
    expect(rate).toBe(18);
  });

  it("falls back to the global setting when no communityId is given", async () => {
    (db.limit as jest.Mock).mockImplementationOnce(() => Promise.resolve([{ value: "16.25" }]));
    const rate = await getHourlyMinimumRate(null);
    expect(rate).toBe(16.25);
  });

  it("defaults to $15/hr when neither a county override nor a global setting exists", async () => {
    (db.limit as jest.Mock)
      .mockImplementationOnce(() => Promise.resolve([])) // no community row
      .mockImplementationOnce(() => Promise.resolve([])); // no global setting row
    const rate = await getHourlyMinimumRate(7);
    expect(rate).toBe(15);
  });
});

describe("getGuaranteedMinimum \u2014 floor is duration-only, helper-independent", () => {
  /**
   * Payment redesign adopted 2026-12-30 (item 1): the compensation floor
   * must NOT depend on the helper \u2014 no tenure-tier multiplier, no county
   * livable-wage override, no pool-health ratio. It is exactly
   * max(flat floor, estimatedHours x GLOBAL hourly rate). The mock queue
   * below provides ONLY the two global-setting queries; any helper,
   * county, tier, or pool-balance lookup would consume a mock out of
   * order and break the expected amounts.
   */
  async function floorFor(globalRate: number, hours: number, flatFloor = 5) {
    (db.limit as jest.Mock)
      .mockImplementationOnce(() => Promise.resolve([{ value: String(flatFloor) }])) // pool_guaranteed_minimum
      .mockImplementationOnce(() => Promise.resolve([{ value: String(globalRate) }])); // pool_minimum_hourly_rate (global)
    return getGuaranteedMinimum(hours);
  }

  it("scales with duration at the global rate", async () => {
    await expect(floorFor(20, 2)).resolves.toBe(40); // 2h * $20/hr
    await expect(floorFor(15, 2)).resolves.toBe(30); // 2h * $15/hr
  });

  it("never pays less than the flat guaranteed-minimum floor", async () => {
    // 0.5h * $10/hr = $5.00, below the $8 flat floor \u2014 the floor wins.
    await expect(floorFor(10, 0.5, /* flatFloor */ 8)).resolves.toBe(8);
  });

  it("returns the flat floor when no hours estimate exists", async () => {
    (db.limit as jest.Mock)
      .mockImplementationOnce(() => Promise.resolve([{ value: "12" }]));
    await expect(getGuaranteedMinimum(null)).resolves.toBe(12);
  });
});

describe("getGuaranteedMinimum — category component (payment redesign item 1)", () => {
  /**
   * Floor = category + duration. Skilled/professional categories floor
   * at 1.5x and care/physical-risk categories at 1.25x the standard
   * duration floor; every other category (and none) stays at 1.0x, so
   * existing standard tasks are unchanged.
   */
  async function floorFor(globalRate: number, hours: number, category?: string | null, flatFloor = 5) {
    (db.limit as jest.Mock)
      .mockImplementationOnce(() => Promise.resolve([{ value: String(flatFloor) }])) // pool_guaranteed_minimum
      .mockImplementationOnce(() => Promise.resolve([{ value: String(globalRate) }])); // pool_minimum_hourly_rate (global)
    return getGuaranteedMinimum(hours, category);
  }

  it("multiplier bands are exactly as adopted", () => {
    expect(getCategoryFloorMultiplier("home_repair")).toBe(1.5);
    expect(getCategoryFloorMultiplier("medical")).toBe(1.5);
    expect(getCategoryFloorMultiplier("legal_aid")).toBe(1.5);
    expect(getCategoryFloorMultiplier("childcare")).toBe(1.25);
    expect(getCategoryFloorMultiplier("senior_care")).toBe(1.25);
    expect(getCategoryFloorMultiplier("tutoring")).toBe(1.25);
    expect(getCategoryFloorMultiplier("mental_health_peer")).toBe(1.25);
    expect(getCategoryFloorMultiplier("moving_labor")).toBe(1.25);
    expect(getCategoryFloorMultiplier("pet_care")).toBe(1.25);
    expect(getCategoryFloorMultiplier("yard_work")).toBe(1);
    expect(getCategoryFloorMultiplier("not_a_category")).toBe(1);
    expect(getCategoryFloorMultiplier(null)).toBe(1);
    expect(getCategoryFloorMultiplier(undefined)).toBe(1);
  });

  it("scales the duration floor for skilled categories", async () => {
    await expect(floorFor(20, 2, "home_repair")).resolves.toBe(60); // 2h * $20 * 1.5
    await expect(floorFor(20, 2, "childcare")).resolves.toBe(50); // 2h * $20 * 1.25
  });

  it("leaves standard categories at the plain duration floor", async () => {
    await expect(floorFor(20, 2, "yard_work")).resolves.toBe(40);
    await expect(floorFor(20, 2, null)).resolves.toBe(40);
  });

  it("applies the category multiplier to the flat floor when no hours estimate exists", async () => {
    (db.limit as jest.Mock)
      .mockImplementationOnce(() => Promise.resolve([{ value: "12" }]));
    await expect(getGuaranteedMinimum(null, "legal_aid")).resolves.toBe(18); // $12 * 1.5
  });
});

describe("resolveCompletionFloor — floor locked at posting (payment redesign item 1)", () => {
  /**
   * Migration 0211: requests posted since the lock carry their
   * posting-time floor in compensation_floor_amount. Completion must use
   * that locked value even when today's live floor differs (pool settings
   * changed after posting); legacy rows without a lock use the live floor.
   */
  it("uses the locked floor when one was stored at posting, ignoring the live floor", () => {
    expect(resolveCompletionFloor(27.5, 40)).toBe(27.5);
    expect(resolveCompletionFloor(27.5, 12)).toBe(27.5);
  });

  it("honours a locked floor of $0 (a valid stored value, not a missing one)", () => {
    expect(resolveCompletionFloor(0, 40)).toBe(0);
  });

  it("falls back to the live floor for legacy rows with no lock", () => {
    expect(resolveCompletionFloor(null, 40)).toBe(40);
    expect(resolveCompletionFloor(undefined, 40)).toBe(40);
  });

  it("falls back to the live floor when the stored value is invalid", () => {
    expect(resolveCompletionFloor(Number.NaN, 40)).toBe(40);
    expect(resolveCompletionFloor(-5, 40)).toBe(40);
  });

  it("rounds the locked floor to whole cents", () => {
    expect(resolveCompletionFloor(27.505, 40)).toBe(27.51);
  });
});
