import {
  canViewExactPoolStats,
  serializePoolStatsForViewer,
  serializePoolStatsPublic,
} from "../lib/pool-stats-public";

const stats = {
  enabled: true,
  guaranteed_minimum: 20,
  minimum_hourly_rate: 15,
  balance: 123.45,
  total_contributed: 500,
  total_fronted: 300,
  helpers_fronted: 4,
  sponsor_count: 2,
  inflow_30d: 100,
  outflow_30d: 90,
  runway_days: 41,
  outstanding_pif_total: 55,
  helpers_earned_7d: 80,
  helpers_paid_7d: 3,
  required_reserve: 750,
  spendable: 0,
  coverage_helper_hours: 8.23,
  pool_health_pct: 16,
  pool_status: "critical" as const,
  reserve_policy: { helpers_covered: 5, guaranteed_hours: 2, safety_multiplier: 5 },
};

const approvedViewer = {
  approval_status: "approved",
  is_suspended: false,
  trust_score: 50,
  deletion_status: "active",
  token_version: 3,
};

describe("serializePoolStatsPublic", () => {
  it("strips every exact figure and keeps only the health band and counts", () => {
    const out = serializePoolStatsPublic(stats) as Record<string, unknown>;
    for (const key of [
      // Exact money: balances, totals, flows, amounts owed.
      "balance",
      "total_contributed",
      "total_fronted",
      "inflow_30d",
      "outflow_30d",
      "outstanding_pif_total",
      "helpers_earned_7d",
      // Rate figures.
      "guaranteed_minimum",
      "minimum_hourly_rate",
      // Exact solvency figures.
      "required_reserve",
      "spendable",
      "pool_health_pct",
      "coverage_helper_hours",
      "runway_days",
      "reserve_policy",
    ]) {
      expect(out).not.toHaveProperty(key);
    }
    // Non-monetary counts and the coarse band stay public.
    expect(out.helpers_paid_7d).toBe(3);
    expect(out.helpers_fronted).toBe(4);
    expect(out.sponsor_count).toBe(2);
    expect(out.enabled).toBe(true);
    expect(out.pool_status).toBe("critical");
    expect(out.pool_health_band).toBe("critical");
    // No exact figure may leak anywhere in the serialized payload.
    expect(JSON.stringify(out)).not.toContain("123.45");
    expect(JSON.stringify(out)).not.toContain("750");
  });

  it("bands health at the pool_status thresholds without the percentage", () => {
    expect(serializePoolStatsPublic({ ...stats, pool_status: "healthy" }).pool_health_band).toBe("healthy");
    expect(serializePoolStatsPublic({ ...stats, pool_status: "low" }).pool_health_band).toBe("low");
    expect(serializePoolStatsPublic({ ...stats, pool_status: "bogus" }).pool_health_band).toBeNull();
  });
});

describe("canViewExactPoolStats", () => {
  it("allows only an approved, good-standing viewer with a current token", () => {
    expect(canViewExactPoolStats(approvedViewer, 3)).toBe(true);
    expect(canViewExactPoolStats(null, 3)).toBe(false);
    expect(canViewExactPoolStats(approvedViewer, undefined)).toBe(false);
    expect(canViewExactPoolStats(approvedViewer, 2)).toBe(false);
    expect(canViewExactPoolStats({ ...approvedViewer, approval_status: "pending" }, 3)).toBe(false);
    expect(canViewExactPoolStats({ ...approvedViewer, is_suspended: true }, 3)).toBe(false);
    expect(canViewExactPoolStats({ ...approvedViewer, trust_score: -1 }, 3)).toBe(false);
    expect(canViewExactPoolStats({ ...approvedViewer, deletion_status: "pending" }, 3)).toBe(false);
  });

  it("returns the full payload only for an exact viewer", () => {
    expect(serializePoolStatsForViewer(stats, true)).toEqual(stats);
    const pub = serializePoolStatsForViewer(stats, false) as Record<string, unknown>;
    expect(pub).not.toHaveProperty("pool_health_pct");
    expect(pub).not.toHaveProperty("balance");
  });
});
