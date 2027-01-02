/**
 * Public shape for GET /pool/stats (unauthenticated transparency view).
 *
 * Adopted 2026-12-30, tightened 2027-01-02 (owner-approved hardening
 * queue): the public audience gets NO exact pool figures at all — not
 * the balance or contributed / fronted / repaid totals, not the
 * solvency figures (required_reserve, spendable, pool_health_pct,
 * coverage_helper_hours, runway_days), and not the rate figures
 * (guaranteed_minimum, minimum_hourly_rate) that would let anyone
 * recompute the reserve. Exact figures tell an unauthenticated reader
 * exactly how much money the fund holds and how close it is to being
 * unable to cover costs. What stays public is the coarse health band
 * (pool_status / pool_health_band: healthy / low / critical) plus
 * non-monetary counts (helpers and sponsors who participated, pending
 * item count) — transparency about whether the fund is healthy,
 * without a live readout of its money.
 * Signed-in approved members keep the full shape (the Home pool card,
 * Pool runway card, and admin views read these fields).
 */

export type PoolHealthBand = "healthy" | "low" | "critical";

export interface PoolStatsViewerRow {
  approval_status: string | null;
  is_suspended: boolean;
  trust_score: number | null;
  deletion_status: string;
  token_version: number;
}

/**
 * Exact figures only for a signed-in, approved account in good standing
 * whose token has not been revoked — the same standing rules
 * requireApproved / requireAdmin enforce. Anything else (no token,
 * pending / denied, suspended, banned, deletion-pending, revoked token,
 * missing row) falls back to the public banded shape, never an error:
 * the banded view must stay available to anonymous visitors.
 */
export function canViewExactPoolStats(
  user: PoolStatsViewerRow | null | undefined,
  authenticatedTokenVersion: number | undefined,
): boolean {
  if (!user) return false;
  if (authenticatedTokenVersion === undefined) return false;
  if (authenticatedTokenVersion !== user.token_version) return false;
  if (user.approval_status !== "approved") return false;
  if (user.is_suspended) return false;
  if (user.trust_score !== null && user.trust_score <= -1) return false;
  if (user.deletion_status !== "active") return false;
  return true;
}

const EXACT_ONLY_KEYS = [
  // Exact money: balances, totals, fees, flows, and amounts owed.
  "balance",
  "total_contributed",
  "net_contributed",
  "stripe_fees",
  "climate_contributions",
  "total_fronted",
  "total_repaid",
  "total_minimums",
  "pending_minimums_total",
  "inflow_30d",
  "outflow_30d",
  "outstanding_pif_total",
  "helpers_earned_7d",
  // Rate figures: combined with any reserve hint they recompute the
  // exact reserve, and on their own they price the fund's coverage.
  "guaranteed_minimum",
  "minimum_hourly_rate",
  // Exact solvency figures.
  "required_reserve",
  "spendable",
  "pool_health_pct",
  "coverage_helper_hours",
  "runway_days",
  "reserve_policy",
] as const;

/**
 * Strip every exact figure from a full pool-stats payload for the
 * public audience, leaving the health band and non-monetary counts.
 * pool_status already IS the coarse health band (healthy / low /
 * critical, derived from pool_health_pct thresholds); it is mirrored
 * as pool_health_band so clients can render the band without ever
 * seeing the percentage it came from.
 */
export function serializePoolStatsPublic<T extends Record<string, unknown>>(
  stats: T,
): Omit<T, (typeof EXACT_ONLY_KEYS)[number]> & { pool_health_band: PoolHealthBand | null } {
  const out: Record<string, unknown> = { ...stats };
  for (const key of EXACT_ONLY_KEYS) {
    delete out[key];
  }
  const status = stats["pool_status"];
  out["pool_health_band"] =
    status === "healthy" || status === "low" || status === "critical" ? status : null;
  return out as Omit<T, (typeof EXACT_ONLY_KEYS)[number]> & {
    pool_health_band: PoolHealthBand | null;
  };
}

export function serializePoolStatsForViewer<T extends Record<string, unknown>>(
  stats: T,
  canViewExact: boolean,
): T | ReturnType<typeof serializePoolStatsPublic<T>> {
  return canViewExact ? stats : serializePoolStatsPublic(stats);
}
