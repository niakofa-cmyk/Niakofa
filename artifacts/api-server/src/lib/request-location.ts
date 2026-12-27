/** Stable neighborhood-level pin for request discovery and unscoped broadcasts. */
export function fuzzRequestCoordinates(
  lat: number,
  lng: number,
  requestId: number,
  _urgency: string,
): { lat: number; lng: number } {
  // Seed the two axes independently so the pin stays stable across refreshes.
  const h1 = (requestId * 2654435761) >>> 0;
  const h2 = (requestId * 1234567891 + 9876543) >>> 0;
  const fuzzLat = ((h1 % 10000) / 10000 - 0.5) * 0.002;
  const fuzzLng = ((h2 % 10000) / 10000 - 0.5) * 0.002
    / Math.cos(lat * (Math.PI / 180));
  return {
    lat: Math.round((lat + fuzzLat) * 1e5) / 1e5,
    lng: Math.round((lng + fuzzLng) * 1e5) / 1e5,
  };
}
