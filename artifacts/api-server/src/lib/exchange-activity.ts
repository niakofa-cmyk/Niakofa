/**
 * Recipient selection for immediate "Exchange activity near me" alerts.
 *
 * The notif_exchange_activity opt-in existed in Settings/Profile and in the
 * push preference gate, but nothing ever sent an "exchange" notification, so
 * the toggle did nothing. Selection mirrors the weekly digest: members with
 * coordinates are matched by distance (same 15-mile radius), members without
 * coordinates fall back to their coarse digest area matching the listing's
 * neighborhood. Granular needs/offers/goods/services/urgent-aid filters are
 * still enforced by the push gate in routes/push.ts.
 */

export const EXCHANGE_ACTIVITY_RADIUS_MILES = 15;
export const EXCHANGE_ACTIVITY_MAX_RECIPIENTS = 100;

export interface ExchangeActivityCandidate {
  id: number;
  lat: number | null;
  lng: number | null;
  area: string | null;
}

export interface ExchangeActivityListing {
  seller_id: number;
  latitude: number | null;
  longitude: number | null;
  neighborhood: string;
}

function haversineMiles(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const radius = 3958.8;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos((lat1 * Math.PI) / 180)
      * Math.cos((lat2 * Math.PI) / 180)
      * Math.sin(dLng / 2) ** 2;
  return radius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function areaMatches(candidateArea: string | null, neighborhood: string): boolean {
  const area = candidateArea?.trim().toLowerCase();
  return Boolean(area) && area === neighborhood.trim().toLowerCase();
}

/**
 * Returns recipient user ids, nearest first (area-only matches last),
 * capped so one listing cannot fan out unboundedly.
 */
export function selectExchangeActivityRecipients(
  candidates: ExchangeActivityCandidate[],
  listing: ExchangeActivityListing,
): number[] {
  const scored: { id: number; distance: number }[] = [];
  for (const candidate of candidates) {
    if (candidate.id === listing.seller_id) continue;
    const hasCoords = candidate.lat != null && candidate.lng != null
      && listing.latitude != null && listing.longitude != null;
    if (hasCoords) {
      const distance = haversineMiles(
        candidate.lat!, candidate.lng!, listing.latitude!, listing.longitude!,
      );
      // Known coordinates decide: a far-away member is not "near me" even
      // if their saved area label happens to match.
      if (distance <= EXCHANGE_ACTIVITY_RADIUS_MILES) {
        scored.push({ id: candidate.id, distance });
      }
    } else if (areaMatches(candidate.area, listing.neighborhood)) {
      scored.push({ id: candidate.id, distance: Number.POSITIVE_INFINITY });
    }
  }
  scored.sort((a, b) => a.distance - b.distance || a.id - b.id);
  return scored.slice(0, EXCHANGE_ACTIVITY_MAX_RECIPIENTS).map((entry) => entry.id);
}
