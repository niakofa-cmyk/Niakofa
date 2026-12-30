/**
 * Payout P1 — arrival gate evidence evaluation (policy adopted 2026-12-30).
 *
 * The arrival gate applies at ARRIVAL, not completion: rides/errands end
 * somewhere else, so their drop-off is a completion concern, not an arrival
 * one. Arrival is checked against the request's pickup/meeting location
 * (requests.lat/lng) for every category.
 *
 * Adopted thresholds:
 *   - the helper's GPS fix must be at most 5 minutes old;
 *   - accuracy of 50 m or better is preferred when the fix carries accuracy;
 *   - the fix must be within the arrival radius of the destination. The
 *     radius is 150 m, widened to the fix's own accuracy when that accuracy
 *     is coarser (a fix that can only place the helper within 300 m cannot
 *     be judged against a 150 m circle) — but a coarse fix is still recorded
 *     as unverified, because "preferred ≤50 m" is part of the policy.
 *
 * This module only EVALUATES and classifies evidence. The /arrived route
 * records the verdict on the request row; it does not block the transition
 * yet, because the adopted fallback for a failed GPS gate (arrival photo /
 * requester code) does not exist in the product yet — blocking arrival with
 * no fallback would strand helpers whose stored ping is merely stale. The
 * payout-release state machine (P3) is the consumer that may hold release
 * on an unverified verdict.
 */
import { distanceMeters } from "./geo";

export const ARRIVAL_FIX_MAX_AGE_MS = 5 * 60 * 1000;
export const ARRIVAL_PREFERRED_ACCURACY_M = 50;
export const ARRIVAL_RADIUS_M = 150;
/** Fixes stamped slightly ahead of the server clock (device clock skew). */
export const ARRIVAL_FIX_MAX_FUTURE_SKEW_MS = 60 * 1000;

export type ArrivalEvidenceStatus =
  | "verified"
  | "unverified_no_fix"
  | "unverified_stale_fix"
  | "unverified_poor_accuracy"
  | "unverified_too_far";

export interface ArrivalEvidence {
  status: ArrivalEvidenceStatus;
  /** Metres between the helper fix and the destination, when computable. */
  distance_m: number | null;
  /** Age of the fix in whole seconds, when a fix timestamp exists. */
  fix_age_seconds: number | null;
}

export interface ArrivalFix {
  lat: number | null | undefined;
  lng: number | null | undefined;
  /** When the fix was recorded server-side (users.location_updated_at). */
  updatedAt: Date | string | null | undefined;
  /** Horizontal accuracy in metres, when the fix carries one. */
  accuracyMeters?: number | null | undefined;
}

export function evaluateArrivalEvidence(args: {
  fix: ArrivalFix;
  destinationLat: number;
  destinationLng: number;
  now?: Date;
}): ArrivalEvidence {
  const now = args.now ?? new Date();
  const { lat, lng, updatedAt, accuracyMeters } = args.fix;

  if (
    lat == null || lng == null ||
    !Number.isFinite(lat) || !Number.isFinite(lng) ||
    updatedAt == null
  ) {
    return { status: "unverified_no_fix", distance_m: null, fix_age_seconds: null };
  }

  const updatedMs = updatedAt instanceof Date ? updatedAt.getTime() : new Date(updatedAt).getTime();
  if (!Number.isFinite(updatedMs)) {
    return { status: "unverified_no_fix", distance_m: null, fix_age_seconds: null };
  }

  const ageMs = now.getTime() - updatedMs;
  const fixAgeSeconds = Math.max(0, Math.round(ageMs / 1000));
  const distance = distanceMeters(lat, lng, args.destinationLat, args.destinationLng);
  const distanceRounded = Math.round(distance);

  if (ageMs > ARRIVAL_FIX_MAX_AGE_MS || ageMs < -ARRIVAL_FIX_MAX_FUTURE_SKEW_MS) {
    return { status: "unverified_stale_fix", distance_m: distanceRounded, fix_age_seconds: fixAgeSeconds };
  }

  const accuracy = accuracyMeters != null && Number.isFinite(accuracyMeters) && accuracyMeters > 0
    ? accuracyMeters
    : null;
  const radius = Math.max(ARRIVAL_RADIUS_M, accuracy ?? 0);
  if (distance > radius) {
    return { status: "unverified_too_far", distance_m: distanceRounded, fix_age_seconds: fixAgeSeconds };
  }

  if (accuracy != null && accuracy > ARRIVAL_PREFERRED_ACCURACY_M) {
    return { status: "unverified_poor_accuracy", distance_m: distanceRounded, fix_age_seconds: fixAgeSeconds };
  }

  return { status: "verified", distance_m: distanceRounded, fix_age_seconds: fixAgeSeconds };
}
