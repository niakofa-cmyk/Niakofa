/**
 * Public shape for GET /pool/stats (unauthenticated transparency view).
 *
 * Adopted 2026-12-30: the endpoint stays public for TOTALS (balance,
 * contributed / fronted / repaid totals, counts, weekly helper totals),
 * but pool health / solvency is shown publicly only as a coarse band.
 * The exact solvency figures — required_reserve, spendable,
 * pool_health_pct, coverage_helper_hours, runway_days — are behind
 * sign-in: they tell an unauthenticated reader exactly how close the
 * pool is to being unable to cover guaranteed minimums, and
 * reserve_policy combined with the public hourly rate would let anyone
 * recompute required_reserve exactly, so it is member-only too.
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
 * the totals view must stay available to anonymous visitors.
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
  "required_reserve",
  "spendable",
  "pool_health_pct",
  "coverage_helper_hours",
  "runway_days",
  "reserve_policy",
] as const;

/**
 * Strip the exact solvency figures from a full pool-stats payload for
 * the public audience. pool_status already IS the coarse health band
 * (healthy / low / critical, derived from pool_health_pct thresholds);
 * it is mirrored as pool_health_band so clients can render the band
 * without ever seeing the percentage it came from.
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
