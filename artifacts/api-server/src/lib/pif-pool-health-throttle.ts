import { PIF_FRONT_CAP } from "./request-create-validation";
import type { PoolHealthBand } from "./pool-stats-public";

/**
 * Pay It Forward waterfall — health-band throttling of new pool fronts
 * (adopted 2026-12-30, payment redesign item 3).
 *
 * "Fronts throttle by pool health band: healthy = normal caps; tight =
 * reduced caps; critical = steward-approved small fronts only."
 *
 * The band is the same one GET /pool/stats publishes: pool_health_pct is
 * the pool balance against the required reserve (reserve policy × hourly
 * minimum rate), capped at 100; >= 100 is "healthy", >= 40 is "low"
 * (the design's "tight"), below that "critical". The thresholds live in
 * routes/pool.ts today; they are mirrored here so creation enforces
 * exactly the band members already see.
 *
 * Cap mapping, derived from the $30 per-request front cap
 * (PIF_FRONT_CAP):
 *   - healthy: the full $30 cap.
 *   - low: half the cap ($15) — fronts keep flowing, exposure halves.
 *   - critical: $0 for self-serve posts. The design reserves critical-
 *     band fronts for steward approval, and no steward-approval path
 *     for fronts exists yet, so a positive front cannot be posted while
 *     the pool is critical; Pay Now and Goodwill stay available, and $0
 *     PIF posts carry no front and are never throttled.
 *
 * This throttle is a creation-time governance cap, not the solvency
 * check: the funded-reserve gate (pool-reserve.ts) still runs under its
 * lock and remains the hard "can the pool actually front this" test.
 */

export type { PoolHealthBand };

/** Reduced front cap while the pool band is "low" (half the normal cap). */
export const PIF_FRONT_CAP_LOW_BAND = PIF_FRONT_CAP / 2;

/** Required reserve in dollars: helpers × hours × hourly rate × safety. */
export function pifRequiredReserveDollars(params: {
  helpersCovered: number;
  guaranteedHours: number;
  safetyMultiplier: number;
  hourlyRate: number;
}): number {
  const raw =
    params.helpersCovered * params.guaranteedHours * params.hourlyRate * params.safetyMultiplier;
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.round(raw * 100) / 100;
}

/** Pool health percentage, mirroring routes/pool.ts (100 when no reserve is required). */
export function poolHealthPct(balance: number, requiredReserve: number): number {
  if (!(requiredReserve > 0)) return 100;
  return Math.min(100, Math.round((balance / requiredReserve) * 100));
}

/** Band thresholds mirror routes/pool.ts: >= 100 healthy, >= 40 low, else critical. */
export function poolHealthBandForPct(pct: number): PoolHealthBand {
  if (pct >= 100) return "healthy";
  if (pct >= 40) return "low";
  return "critical";
}

/** Maximum new PIF front (dollars) a self-serve post may carry in a band. */
export function pifFrontCapForBand(band: PoolHealthBand): number {
  if (band === "healthy") return PIF_FRONT_CAP;
  if (band === "low") return PIF_FRONT_CAP_LOW_BAND;
  return 0;
}

export interface PifFrontThrottle {
  band: PoolHealthBand;
  pool_health_pct: number;
  /** Maximum front allowed in this band (dollars). */
  cap: number;
  /** True when the requested front fits the band's cap. */
  allowed: boolean;
}

export function evaluatePifFrontThrottle(params: {
  front: number;
  balance: number;
  requiredReserve: number;
}): PifFrontThrottle {
  const pct = poolHealthPct(params.balance, params.requiredReserve);
  const band = poolHealthBandForPct(pct);
  const cap = pifFrontCapForBand(band);
  return {
    band,
    pool_health_pct: pct,
    cap,
    allowed: params.front <= cap,
  };
}
