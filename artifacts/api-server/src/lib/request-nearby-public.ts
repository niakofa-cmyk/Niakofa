import type { AccountLabels } from "./account-labels";

/**
 * Allowlist serializer for GET /requests/nearby (signed-in, approved
 * discovery, including emergency requests — the route is behind
 * requireAuth + requireApproved, so nothing here is served signed-out).
 * The raw help_requests row must never be spread into this response: it
 * carries the PostGIS `geog` column (the exact request point in EWKB form,
 * defeating coordinate fuzzing), the requester's hardship note, the Stripe
 * travel-authorization PaymentIntent id, client / completion operation
 * keys, moderation internals, pledge balances/status, money amounts, and
 * helper-cancel audit fields. Only fields a nearby helper needs to decide
 * whether to open/claim the request are included; lat/lng passed in here
 * are already fuzzed by the route.
 */
export interface NearbyRequestRow {
  id: number;
  title: string;
  description: string | null;
  category: string;
  urgency: string;
  status: string;
  payment_type: string;
  requester_id: number;
  helper_id: number | null;
  lat: number;
  lng: number;
  neighborhood: string | null;
  created_at: Date | string;
  estimated_hours: number | null;
  photo_url: string | null;
  distance_miles: number;
  requester_name: string | null;
  requester_avatar: string | null;
}

export function toPublicNearbyRequest(row: NearbyRequestRow) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    urgency: row.urgency,
    status: row.status,
    payment_type: row.payment_type,
    requester_id: row.requester_id,
    helper_id: row.helper_id,
    lat: row.lat,
    lng: row.lng,
    neighborhood: row.neighborhood,
    created_at: row.created_at,
    estimated_hours: row.estimated_hours,
    photo_url: row.photo_url,
    distance_miles: row.distance_miles,
    requester_name: row.requester_name,
    requester_avatar: row.requester_avatar,
    helper_name: null,
    estimated_duration_min: Math.round(row.distance_miles * 3),
  };
}

/**
 * Allowlist serializer for authenticated non-participant viewers of
 * GET /requests (list) and GET /requests/:id (detail). Same rule as the
 * nearby feed: never spread the raw row. Full row only for the
 * requester, assigned helper, or an admin; everyone else gets discovery
 * fields plus lifecycle timestamps, with lat/lng already fuzzed by the
 * route (including emergency requests). pledge_amount is the public
 * offer amount helpers price against; pledge_paid/pledge_status (the
 * requester's repayment state) stay private.
 */
export interface NonParticipantRequestRow extends Omit<NearbyRequestRow, "distance_miles" | "requester_name" | "requester_avatar"> {
  pay_it_forward_amount: number | null;
  pledge_amount: number | null;
  claimed_at: Date | string | null;
  completed_at: Date | string | null;
  cancelled_at: Date | string | null;
  updated_at: Date | string | null;
}

export interface NonParticipantRequestExtras {
  requester_name: string | null;
  requester_avatar: string | null;
  helper_name: string | null;
  helper_avatar?: string | null;
  requester_goodwill_score?: number | null;
  /**
   * Account labels (spec 2027-01-02, slice C): the requester's and the
   * assigned helper's assembled labels, so in-context surfaces render the
   * same role badges / earned markers the profiles show (a steward acting
   * on a request carries the Steward badge here, a verified vendor the
   * Vendor badge + Verified marker). Labels are the public profile facts
   * GET /users/:id/public already serves — kind, roles, markers only,
   * never standing, money, or contact data — so they are safe on this
   * allowlist. Optional: lifecycle mutation responses that build extras
   * without a label lookup simply omit them.
   */
  requester_labels?: AccountLabels | null;
  helper_labels?: AccountLabels | null;
}

export function toNonParticipantRequest(row: NonParticipantRequestRow, extras: NonParticipantRequestExtras) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    urgency: row.urgency,
    status: row.status,
    payment_type: row.payment_type,
    requester_id: row.requester_id,
    helper_id: row.helper_id,
    lat: row.lat,
    lng: row.lng,
    neighborhood: row.neighborhood,
    pay_it_forward_amount: row.pay_it_forward_amount,
    pledge_amount: row.pledge_amount,
    created_at: row.created_at,
    claimed_at: row.claimed_at,
    completed_at: row.completed_at,
    cancelled_at: row.cancelled_at,
    updated_at: row.updated_at,
    estimated_hours: row.estimated_hours,
    photo_url: row.photo_url,
    requester_name: extras.requester_name,
    requester_avatar: extras.requester_avatar,
    helper_name: extras.helper_name,
    helper_avatar: extras.helper_avatar ?? null,
    ...(extras.requester_goodwill_score !== undefined
      ? { requester_goodwill_score: extras.requester_goodwill_score }
      : {}),
    ...(extras.requester_labels !== undefined
      ? { requester_labels: extras.requester_labels }
      : {}),
    ...(extras.helper_labels !== undefined
      ? { helper_labels: extras.helper_labels }
      : {}),
    distance_miles: null,
    estimated_duration_min: null,
  };
}
