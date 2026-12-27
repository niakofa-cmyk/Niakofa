/**
 * BUG-030: Shared haversine distance utilities
 *
 * Previously `distanceMiles` was defined inline in requests.ts. An equivalent
 * `distanceMeters` lives on the frontend in AppContext.tsx. Having two copies
 * means any formula correction must be applied twice. This module is the
 * single server-side source of truth for geographic distance calculations.
 *
 * Import from here wherever distance-based filtering or sorting is needed.
 */

/**
 * Haversine great-circle distance in miles.
 * R = 3958.8 miles (mean Earth radius).
 */
export function distanceMiles(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 3958.8;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.min(1, Math.max(0,
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2));
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Haversine great-circle distance in meters.
 * R = 6371000 meters (mean Earth radius).
 */
export function distanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const R = 6_371_000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.min(1, Math.max(0,
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2));
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Rough helper ETA in whole minutes from straight-line distance.
 * 3 min/mile (~20 mph urban driving baseline). A helper who is any
 * positive distance away must never read "~0 min away" — floor at 1.
 * Returns null for unknown/invalid distance so callers can hide the ETA.
 */
export function estimateEtaMinutes(distanceMilesValue: number | null | undefined): number | null {
  if (distanceMilesValue == null || !Number.isFinite(distanceMilesValue) || distanceMilesValue < 0) return null;
  if (distanceMilesValue === 0) return 0;
  return Math.max(1, Math.round(distanceMilesValue * 3));
}
