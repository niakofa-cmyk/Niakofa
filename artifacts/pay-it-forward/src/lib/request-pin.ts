/**
 * Request-form map pin from the URL.
 *
 * The map screen's "Request Help Here" pill and its long-press gesture land
 * on the request form with ?lat=&lng= for the place the requester was
 * actually looking at. Both params must be present and form a real
 * coordinate: a missing param must never become 0 (Number(null) === 0 put
 * the pin at 0.00000, 0.00000 in the Gulf of Guinea on every plain visit),
 * and an explicit 0,0 is open ocean, never a deliberate land pin.
 */
export function parseUrlPin(
  params: { get(name: string): string | null } | null | undefined,
): { lat: number; lng: number } | null {
  if (!params) return null;
  const rawLat = params.get("lat");
  const rawLng = params.get("lng");
  if (rawLat === null || rawLng === null) return null;
  if (rawLat.trim() === "" || rawLng.trim() === "") return null;
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return { lat, lng };
}
