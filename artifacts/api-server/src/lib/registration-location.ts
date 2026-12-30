/**
 * Registration / location-ping city derivation (location-awareness L1).
 *
 * Both signup paths (email + Google) and the GPS ping handler receive
 * coordinates and reverse-geocode them for community assignment, but the
 * resolved place was thrown away: registration never persisted lat/lng at
 * all, and users.city was only ever set by a manual profile edit. Located
 * users therefore stayed "City not listed" and city-less viewers' People
 * lists were steered by a hardcoded pilot-city fallback.
 *
 * This module turns a reverse-geocoded place into the stored city label
 * ("Fort Worth, TX" — the format profile edits and the People filter
 * already use) and derives it from coordinates fail-soft: a geocoder
 * outage must never block registration or a location ping, it only means
 * the city stays unset until the next successful fix.
 */

export interface ResolvedPlaceLike {
  city: string | null;
  state_short: string | null;
  state: string | null;
}

/** "Fort Worth, TX" when city + state code resolve, bare city otherwise. */
export function formatResolvedCity(place: ResolvedPlaceLike | null | undefined): string | null {
  const city = place?.city?.trim();
  if (!city) return null;
  const stateShort = place?.state_short?.trim().toUpperCase();
  return stateShort ? `${city}, ${stateShort}` : city;
}

/**
 * Derive the stored city label for a fresh fix, or null when the place
 * cannot be resolved (no city in the geocode result, or the geocoder is
 * unavailable). Never throws.
 */
export async function deriveCityFromCoords(
  lat: number | null | undefined,
  lng: number | null | undefined,
): Promise<string | null> {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  try {
    // Lazy import, mirroring community-pool: this lib is pulled in by
    // routes that should not eagerly load the whole civic router. The
    // geocode result is cached by ~110m grid cell, so the community
    // assignment lookup for the same fix makes this a cache hit.
    const { reverseGeocode } = await import("../routes/civic");
    return formatResolvedCity(await reverseGeocode(lat, lng));
  } catch {
    return null;
  }
}
