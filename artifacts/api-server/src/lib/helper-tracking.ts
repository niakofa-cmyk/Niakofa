import { fuzzRequestCoordinates } from "./request-location";
import { stableLocationFuzzOffsets } from "./location-fuzz";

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
  const offsets = stableLocationFuzzOffsets("helper", userId);
  const fuzzLat = offsets.lat;
  const fuzzLng = offsets.lng / Math.cos(lat * (Math.PI / 180));
  return {
    lat: Math.round((lat + fuzzLat) * 1e5) / 1e5,
    lng: Math.round((lng + fuzzLng) * 1e5) / 1e5,
  };
}

export interface HelperNearbyCandidateBounds {
  latitudeMin: number;
  latitudeMax: number;
  longitudeMin?: number;
  longitudeMax?: number;
}

const HELPER_LOCATION_FUZZ_MAX_MILES = 0.1;
const ROUNDED_DISTANCE_MARGIN_MILES = 0.05;
const CANDIDATE_BOUNDS_SAFETY_MARGIN_MILES = 0.001;

/**
 * Candidate lookup must include the complete public-fuzz envelope. The final
 * distance check uses the returned approximate point; consulting an exact
 * coordinate in a tighter prefilter would expose it through repeated queries.
 */
export function helperNearbyCandidateBounds(
  location: { lat: number; lng: number },
  radiusMiles: number,
): HelperNearbyCandidateBounds {
  const candidateRadiusMiles = Math.max(0, radiusMiles)
    + HELPER_LOCATION_FUZZ_MAX_MILES
    + ROUNDED_DISTANCE_MARGIN_MILES
    + CANDIDATE_BOUNDS_SAFETY_MARGIN_MILES;
  const latitudeDelta = candidateRadiusMiles / 68;
  const latitudeMin = Math.max(-90, location.lat - latitudeDelta);
  const latitudeMax = Math.min(90, location.lat + latitudeDelta);
  const maxAbsoluteLatitude = Math.max(Math.abs(latitudeMin), Math.abs(latitudeMax));
  const cosineAtEdge = Math.cos(Math.min(89.999, maxAbsoluteLatitude) * Math.PI / 180);
  const longitudeDelta = candidateRadiusMiles / (68 * cosineAtEdge);

  // At a pole or across the antimeridian, omit the longitude prefilter rather
  // than risk excluding an eligible approximate point.
  if (!Number.isFinite(longitudeDelta)
    || longitudeDelta >= 180
    || location.lng - longitudeDelta < -180
    || location.lng + longitudeDelta > 180) {
    return { latitudeMin, latitudeMax };
  }

  return {
    latitudeMin,
    latitudeMax,
    longitudeMin: location.lng - longitudeDelta,
    longitudeMax: location.lng + longitudeDelta,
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

export interface EmergencyRequestLocationViewer {
  id: number;
  is_admin: boolean;
  approval_status: string | null;
  is_suspended: boolean | null;
  deletion_status: string | null;
  trust_score: number | null;
}

export interface EmergencyRequestLocationRecord {
  id: number;
  requester_id: number;
  helper_id: number | null;
  status: string;
  urgency: string;
}

export interface RequestHttpSerializationOptions {
  emergencyCoordinatesAlreadyFuzzed?: boolean;
}

function isPlainRecord(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Exact emergency destinations are limited to the requester, active admin, or eligible matched helper. */
export function canViewExactEmergencyRequestLocation(
  request: EmergencyRequestLocationRecord | null | undefined,
  viewer: EmergencyRequestLocationViewer | null | undefined,
): boolean {
  if (!request
    || request.urgency !== "emergency"
    || !Number.isSafeInteger(request.id) || request.id <= 0
    || !Number.isSafeInteger(request.requester_id) || request.requester_id <= 0
    || typeof request.status !== "string"
    || !viewer
    || !Number.isSafeInteger(viewer.id) || viewer.id <= 0) return false;

  const viewerIsActiveAndApproved = viewer.approval_status === "approved"
    && viewer.is_suspended === false
    && viewer.deletion_status === "active"
    && (viewer.trust_score == null || viewer.trust_score > -1);
  if (!viewerIsActiveAndApproved) return false;
  if (request.requester_id === viewer.id) return true;
  if (viewer.is_admin === true) return true;

  return request.helper_id === viewer.id
    && (TRACKING_ACTIVE_STATUSES as readonly string[]).includes(request.status);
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

/**
 * Private help_requests columns that must never ride a realtime payload.
 * Lifecycle callers broadcast the full updated row platform-wide, so this
 * mirrors the non-participant HTTP serializer (request-nearby-public.ts):
 * hardship details, Stripe travel-authorization id/amounts, moderation
 * internals, pledge repayment state, operation keys, and cancel audit.
 * Participants who need the full row refetch it over HTTP, where viewer
 * gating applies. pledge_amount (the public offer) stays.
 */
const REQUEST_PRIVATE_FIELDS = new Set([
  "arrival_lat",
  "arrival_lng",
  // Arrival-gate evidence (P1) is participant/admin HTTP data, never a
  // platform-wide broadcast: the verdict and its fix-derived numbers stay
  // off realtime payloads.
  "arrival_evidence_status",
  "arrival_distance_m",
  "arrival_fix_age_seconds",
  "lat",
  "lng",
  "geog",
  "hardship_note",
  "hardship_requested_at",
  "travel_authorization_intent_id",
  "travel_authorization_max_cents",
  "travel_authorization_captured_cents",
  "travel_authorization_expires_at",
  "client_request_id",
  "completion_operation_key",
  "moderation_status",
  "moderation_reason",
  "pledge_paid",
  "pledge_status",
  "last_helper_cancel_reason",
  "last_cancelled_by_helper_id",
  "helper_cancelled_at",
  "cancellation_policy_accepted_at",
  "expiry_nudge_sent_at",
  "nia_checkin_sent_at",
]);

/** Request broadcasts are platform-wide; never include a helper's arrival fix or private row fields. */
export function sanitizeRequestBroadcastPayload(payload: unknown): unknown {
  if (Array.isArray(payload)) return payload.map(sanitizeRequestBroadcastPayload);
  if (!payload || typeof payload !== "object" || !isPlainRecord(payload)) return payload;
  const source = payload as Record<string, unknown>;
  const sanitized = Object.fromEntries(
    Object.entries(source)
      .filter(([key]) => !REQUEST_PRIVATE_FIELDS.has(key))
      .map(([key, value]) => [key, sanitizeRequestBroadcastPayload(value)]),
  );
  const { id, lat, lng, urgency } = source;
  if (Number.isSafeInteger(id) && (id as number) > 0
    && typeof lat === "number" && Number.isFinite(lat) && lat >= -90 && lat <= 90
    && typeof lng === "number" && Number.isFinite(lng) && lng >= -180 && lng <= 180
    && typeof urgency === "string") {
    return { ...sanitized, ...fuzzRequestCoordinates(lat, lng, id as number, urgency) };
  }
  return sanitized;
}

/** Detect emergency request coordinates before loading viewer eligibility. */
export function containsEmergencyRequestLocation(payload: unknown): boolean {
  if (Array.isArray(payload)) return payload.some(containsEmergencyRequestLocation);
  if (!payload || typeof payload !== "object" || !isPlainRecord(payload)) return false;
  const source = payload as Record<string, unknown>;
  if (source.urgency === "emergency" && ("lat" in source || "lng" in source)) return true;
  return Object.values(source).some(containsEmergencyRequestLocation);
}

/** Strip stored helper arrival fixes and gate exact emergency destinations in HTTP responses. */
export function sanitizeRequestHttpPayload(
  payload: unknown,
  viewer?: EmergencyRequestLocationViewer | null,
  options: RequestHttpSerializationOptions = {},
): unknown {
  if (Array.isArray(payload)) {
    return payload.map((entry) => sanitizeRequestHttpPayload(entry, viewer, options));
  }
  if (!payload || typeof payload !== "object" || !isPlainRecord(payload)) return payload;
  const source = payload as Record<string, unknown>;
  const sanitized = Object.fromEntries(
    Object.entries(payload as Record<string, unknown>)
      .filter(([key]) => key !== "arrival_lat" && key !== "arrival_lng" && key !== "arrival_distance_m" && key !== "arrival_fix_age_seconds")
      .map(([key, value]) => [key, sanitizeRequestHttpPayload(value, viewer, options)]),
  );

  if (source.urgency !== "emergency"
    || options.emergencyCoordinatesAlreadyFuzzed
    || !("lat" in source || "lng" in source)
    || canViewExactEmergencyRequestLocation(source as unknown as EmergencyRequestLocationRecord, viewer)) {
    return sanitized;
  }

  const { id, lat, lng } = source;
  if (!Number.isSafeInteger(id)
    || typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90
    || typeof lng !== "number" || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    delete sanitized.lat;
    delete sanitized.lng;
    return sanitized;
  }
  return { ...sanitized, ...fuzzRequestCoordinates(lat, lng, id as number, "emergency") };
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

/**
 * Money events are broadcast platform-wide as refresh triggers, but the
 * amount, wallet balance, and Stripe transfer/PaymentIntent ids are the
 * earner's private financial data. Strip them from broadcasts (and from
 * persisted unified-event replay); ids stay so clients can refetch.
 * Targeted sends to the earner keep their payload — see
 * sanitizeTargetedRealtimePayload.
 */
const FINANCIAL_BROADCAST_TYPES = new Set([
  "payout_sent",
  "pool_front_paid",
  "wallet_cashout",
  "wallet_cashout_reversed",
  "pledge_paid",
  "pledge_scheduled",
  "tip_paid",
  "payment_completed",
  "payment_refunded",
  "payment_disputed",
  "payment_dispute_closed",
  "payouts_enabled",
  "payment_confirmed",
  "PAYMENT_CONFIRMED",
]);
const FINANCIAL_PRIVATE_FIELDS = new Set([
  "amount",
  "amount_cents",
  "tip_amount_cents",
  "new_balance",
  "balance",
  "transfer_id",
  "stripe_transfer_id",
  "paymentIntentId",
  "payment_intent_id",
  "cashout_id",
  // Who paid/earned, what the help request was called, and when a
  // repayment is scheduled are the participant's private financial
  // details too — a broadcast is only a refresh trigger (request_id
  // stays). Full notices go targeted to the participant.
  "user_id",
  "userId",
  "helper_id",
  "requester_id",
  "request_title",
  "scheduled_date",
]);

function sanitizeFinancialBroadcastPayload(payload: unknown): unknown {
  if (Array.isArray(payload)) return payload.map(sanitizeFinancialBroadcastPayload);
  if (!payload || typeof payload !== "object" || !isPlainRecord(payload)) return payload;
  return Object.fromEntries(
    Object.entries(payload as Record<string, unknown>)
      .filter(([key]) => !FINANCIAL_PRIVATE_FIELDS.has(key))
      .map(([key, value]) => [key, sanitizeFinancialBroadcastPayload(value)]),
  );
}

/** Apply privacy rules before a broadcast is persisted or serialized. */
export function sanitizeRealtimeBroadcastPayload(type: string, payload: unknown): unknown {
  if (FINANCIAL_BROADCAST_TYPES.has(type)) return sanitizeFinancialBroadcastPayload(payload);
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
  return REQUEST_BROADCAST_TYPES.has(type) || REQUEST_UNIFIED_EVENT_TYPES.has(type)
    ? sanitizeRequestBroadcastPayload(payload)
    : payload;
}

/** Request events sent to specific users still need location serialization; helper GPS remains separately authorized. */
export function sanitizeTargetedRealtimePayload(type: string, payload: unknown): unknown {
  if (type === "helper_location") return payload;
  // A targeted money notice goes to the earner themselves (e.g. tip
  // payment_completed), so its amount is theirs to see.
  if (FINANCIAL_BROADCAST_TYPES.has(type)) return payload;
  return sanitizeRealtimeBroadcastPayload(type, payload);
}
