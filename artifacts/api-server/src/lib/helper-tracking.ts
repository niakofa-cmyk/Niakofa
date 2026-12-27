import { fuzzRequestCoordinates } from "./request-location";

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

/** Stable, opt-in map approximation; never use the source fix in responses. */
export function fuzzHelperCoords(lat: number, lng: number, userId: number): { lat: number; lng: number } {
  const h1 = Math.abs(Math.sin(userId * 127.1 + 43758.5453) * 43758.5453);
  const h2 = Math.abs(Math.sin(userId * 311.7 + 78231.1234) * 78231.1234);
  const fuzzLat = ((h1 % 10000) / 10000 - 0.5) * 0.002;
  const fuzzLng = ((h2 % 10000) / 10000 - 0.5) * 0.002 / Math.cos(lat * (Math.PI / 180));
  return {
    lat: Math.round((lat + fuzzLat) * 1e5) / 1e5,
    lng: Math.round((lng + fuzzLng) * 1e5) / 1e5,
  };
}

export interface TrackingRequestRow {
  id: number;
  requester_id: number;
  helper_id: number | null;
  status: string;
  requester_approval_status: string | null;
  requester_is_suspended: boolean | null;
  requester_deletion_status: string | null;
}

export interface TrackingHelperState {
  id: number;
  approval_status: string | null;
  helper_status: string | null;
  helper_mode_active: boolean;
  is_suspended: boolean;
  deletion_status: string | null;
}

export interface ExactLocationTarget {
  request_id: number;
  requester_id: number;
}

function isPlainRecord(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Fail closed unless both accounts and the request are currently eligible. */
export function exactLocationTargets(
  helper: TrackingHelperState | null | undefined,
  rows: TrackingRequestRow[],
): ExactLocationTarget[] {
  if (!helper
    || !Number.isSafeInteger(helper.id) || helper.id <= 0
    || helper.approval_status !== "approved"
    || helper.helper_status !== "approved"
    || !helper.helper_mode_active
    || helper.is_suspended
    || helper.deletion_status !== "active") return [];

  const targets = new Map<number, ExactLocationTarget>();
  const ambiguousRequests = new Set<number>();
  for (const row of rows) {
    if (!Number.isSafeInteger(row.id) || row.id <= 0) continue;
    if (!Number.isSafeInteger(row.requester_id) || row.requester_id <= 0) continue;
    if (row.helper_id !== helper.id || row.requester_id === helper.id) continue;
    if (!(TRACKING_ACTIVE_STATUSES as readonly string[]).includes(row.status)) continue;
    if (row.requester_approval_status !== "approved"
      || row.requester_is_suspended !== false
      || row.requester_deletion_status !== "active") continue;
    if (ambiguousRequests.has(row.id)) continue;
    const target = { request_id: row.id, requester_id: row.requester_id };
    const previous = targets.get(row.id);
    // Duplicate rows for the same request are ambiguous; revoke rather than
    // choosing a recipient based on result ordering.
    if (previous && previous.requester_id !== target.requester_id) {
      targets.delete(row.id);
      ambiguousRequests.add(row.id);
      continue;
    }
    if (!previous) targets.set(row.id, target);
  }
  return [...targets.values()];
}

/**
 * Defense-in-depth for the broadcast path: a helper_* event must never carry
 * coordinates or identity to the whole hub, even if a future caller passes
 * them. Targeted sendToUsers delivery (matched requester) is unaffected.
 */
export function sanitizeHelperBroadcastPayload(payload: unknown): unknown {
  if (Array.isArray(payload)) return payload.map(sanitizeHelperBroadcastPayload);
  if (!payload || typeof payload !== "object" || !isPlainRecord(payload)) return payload;
  const forbidden = new Set(["lat", "lng", "latitude", "longitude", "name", "heading", "speed"]);
  return Object.fromEntries(
    Object.entries(payload as Record<string, unknown>)
      .filter(([key]) => !forbidden.has(key.toLowerCase()))
      .map(([key, value]) => [key, sanitizeHelperBroadcastPayload(value)]),
  );
}

/** Request broadcasts are platform-wide; never include a helper's arrival fix. */
export function sanitizeRequestBroadcastPayload(payload: unknown): unknown {
  if (Array.isArray(payload)) return payload.map(sanitizeRequestBroadcastPayload);
  if (!payload || typeof payload !== "object" || !isPlainRecord(payload)) return payload;
  const source = payload as Record<string, unknown>;
  const sanitized = Object.fromEntries(
    Object.entries(source)
      .filter(([key]) => !["arrival_lat", "arrival_lng", "lat", "lng"].includes(key))
      .map(([key, value]) => [key, sanitizeRequestBroadcastPayload(value)]),
  );
  const { id, lat, lng, urgency } = source;
  if (Number.isSafeInteger(id)
    && typeof lat === "number" && Number.isFinite(lat) && lat >= -90 && lat <= 90
    && typeof lng === "number" && Number.isFinite(lng) && lng >= -180 && lng <= 180
    && typeof urgency === "string") {
    return { ...sanitized, ...fuzzRequestCoordinates(lat, lng, id as number, urgency) };
  }
  return sanitized;
}

/** Strip stored helper arrival fixes from every HTTP response in requests.ts. */
export function sanitizeRequestHttpPayload(payload: unknown): unknown {
  if (Array.isArray(payload)) return payload.map(sanitizeRequestHttpPayload);
  if (!payload || typeof payload !== "object" || !isPlainRecord(payload)) return payload;
  return Object.fromEntries(
    Object.entries(payload as Record<string, unknown>)
      .filter(([key]) => key !== "arrival_lat" && key !== "arrival_lng")
      .map(([key, value]) => [key, sanitizeRequestHttpPayload(value)]),
  );
}

const REQUEST_BROADCAST_TYPES = new Set([
  "request_updated",
  "REQUEST_CREATED",
  "REQUEST_ACCEPTED",
  "REQUEST_CANCELLED",
  "HELPER_MOVING",
  "HELPER_ARRIVED",
  "REQUEST_COMPLETED",
  "new_request",
]);
const REQUEST_UNIFIED_EVENT_TYPES = new Set([
  "request.created",
  "request.updated",
  "request.status_changed",
]);
const HELPER_UNIFIED_EVENT_TYPES = new Set([
  "helper.location",
  "helper_location",
  "helper.presence",
]);

/** Apply privacy rules before a broadcast is persisted or serialized. */
export function sanitizeRealtimeBroadcastPayload(type: string, payload: unknown): unknown {
  if (type === "helper_location") return {};
  if (type === "helper_online" || type === "helper_offline") {
    const id = payload && typeof payload === "object"
      ? (payload as Record<string, unknown>).id
      : undefined;
    return Number.isSafeInteger(id) && (id as number) > 0 ? { id } : {};
  }
  if (type === "unified_event" && payload && typeof payload === "object" && isPlainRecord(payload)) {
    const eventType = payload.event_type;
    if (typeof eventType === "string" && HELPER_UNIFIED_EVENT_TYPES.has(eventType)) {
      return { ...payload, payload: {} };
    }
    if (typeof eventType === "string" && REQUEST_UNIFIED_EVENT_TYPES.has(eventType)) {
      return sanitizeRequestBroadcastPayload(payload);
    }
  }
  return REQUEST_BROADCAST_TYPES.has(type)
    ? sanitizeRequestBroadcastPayload(payload)
    : payload;
}
