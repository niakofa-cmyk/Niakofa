/**
 * Helper live-tracking audience policy.
 *
 * Exact helper coordinates are safety-sensitive: they may go only to the
 * requester of a currently matched request (claimed / en_route / arrived).
 * Everyone else — signed-out, unapproved, unrelated members, and requesters
 * whose request is open/cancelled/completed — gets nothing exact. The
 * general map uses the fuzzed, opt-in GET /helpers/online list instead.
 */
export const TRACKING_ACTIVE_STATUSES = ["claimed", "en_route", "arrived"] as const;

export interface TrackingRequestRow {
  requester_id: number;
  helper_id: number | null;
  status: string;
}

/** Requester ids entitled to this helper's exact position right now. */
export function exactLocationAudience(
  helperId: number,
  rows: TrackingRequestRow[],
): number[] {
  const audience = new Set<number>();
  for (const row of rows) {
    if (row.helper_id !== helperId) continue;
    if (!(TRACKING_ACTIVE_STATUSES as readonly string[]).includes(row.status)) continue;
    if (!Number.isSafeInteger(row.requester_id) || row.requester_id <= 0) continue;
    if (row.requester_id === helperId) continue;
    audience.add(row.requester_id);
  }
  return [...audience];
}

/**
 * Defense-in-depth for the broadcast path: a helper_* event must never carry
 * coordinates or identity to the whole hub, even if a future caller passes
 * them. Targeted sendToUsers delivery (matched requester) is unaffected.
 */
export function sanitizeHelperBroadcastPayload(payload: unknown): unknown {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const { lat: _lat, lng: _lng, latitude: _latitude, longitude: _longitude,
    name: _name, heading: _heading, speed: _speed, ...rest } =
    payload as Record<string, unknown>;
  return rest;
}
