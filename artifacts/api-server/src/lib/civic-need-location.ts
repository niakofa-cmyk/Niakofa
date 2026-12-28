/** Exact civic-need location is poster/claimant-only. Everyone else gets
 * coarse (~1km) coordinates and no street address, so a URL overlay ID or
 * map pin never grants exact-location access. */
export function roundCoordinate(value: number): number;
export function roundCoordinate(value: number | null): number | null;
export function roundCoordinate(value: number | null): number | null {
  return value == null ? null : Math.round(value * 100) / 100;
}

export function serializeCivicNeedLocation<T extends {
  lat: number | null;
  lng: number | null;
  address?: string | null;
  posted_by_user_id?: number | null;
  claimed_by_user_id?: number | null;
}>(need: T, viewerId: number): Omit<T, "posted_by_user_id"> {
  const { posted_by_user_id, ...rest } = need;
  const privileged = posted_by_user_id === viewerId || need.claimed_by_user_id === viewerId;
  if (privileged) return rest;
  return {
    ...rest,
    lat: roundCoordinate(need.lat),
    lng: roundCoordinate(need.lng),
    ...(need.address !== undefined ? { address: null } : {}),
  };
}
