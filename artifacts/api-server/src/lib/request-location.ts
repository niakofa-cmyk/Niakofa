import { stableLocationFuzzOffsets } from "./location-fuzz";

/** Stable neighborhood-level pin for request discovery and unscoped broadcasts. */
export function fuzzRequestCoordinates(
  lat: number,
  lng: number,
  requestId: number,
  _urgency: string,
): { lat: number; lng: number } {
  const offsets = stableLocationFuzzOffsets("request", requestId);
  const fuzzLat = offsets.lat;
  const fuzzLng = offsets.lng / Math.cos(lat * (Math.PI / 180));
  const fuzzCoordinate = (value: number, offset: number, min: number, max: number): number => {
    const rounded = Math.round((value + offset) * 1e5) / 1e5;
    if (rounded !== value) return rounded;
    // Rounding can erase a small deterministic offset and accidentally return
    // an exact source coordinate. Keep each axis approximate even in that case.
    const fallback = value + 0.0001 <= max ? 0.0001 : -0.0001;
    const adjusted = Math.round((value + fallback) * 1e5) / 1e5;
    return Math.max(min, Math.min(max, adjusted));
  };
  return {
    lat: fuzzCoordinate(lat, fuzzLat, -90, 90),
    lng: fuzzCoordinate(lng, fuzzLng, -180, 180),
  };
}
