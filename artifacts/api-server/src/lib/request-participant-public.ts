/**
 * Participant view of a help request (GET /requests list, GET /requests/:id).
 *
 * Non-participants already get the allowlist in request-nearby-public.ts,
 * but participants received the raw row. That handed the assigned helper
 * the requester's private hardship note (written for the admin forgiveness
 * queue), pledge repayment state, and travel-authorization amounts, and
 * handed both parties internals neither needs: the Stripe
 * travel-authorization PaymentIntent id, client/completion operation keys,
 * moderation reason, and worker dedupe markers.
 *
 * The requester keeps their own hardship/pledge/travel-auth fields (the
 * wallet reads pledge_paid/pledge_status/hardship_requested_at). Admins
 * keep the full row here; admin queues have their own routes.
 */
export type RequestParticipantRole = "requester" | "helper" | "admin";

const ALWAYS_PRIVATE = new Set([
  "geog",
  "travel_authorization_intent_id",
  "client_request_id",
  "completion_operation_key",
  "moderation_reason",
  "expiry_nudge_sent_at",
  "nia_checkin_sent_at",
]);

const REQUESTER_PRIVATE = new Set([
  "hardship_note",
  "hardship_requested_at",
  "pledge_paid",
  "pledge_status",
  "travel_authorization_max_cents",
  "travel_authorization_captured_cents",
  "travel_authorization_expires_at",
]);

export function toParticipantRequest<T extends Record<string, unknown>>(
  row: T,
  role: RequestParticipantRole,
): Record<string, unknown> {
  if (role === "admin") return { ...row };
  return Object.fromEntries(
    Object.entries(row).filter(
      ([key]) =>
        !ALWAYS_PRIVATE.has(key) &&
        !(role === "helper" && REQUESTER_PRIVATE.has(key)),
    ),
  );
}
