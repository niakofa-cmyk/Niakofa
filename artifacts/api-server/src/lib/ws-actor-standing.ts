/**
 * Realtime actor standing.
 *
 * A WebSocket socket may register while its account is still pending
 * approval — that is how the app receives the account_approval_decided
 * broadcast the moment an admin decides. Registration is therefore NOT
 * proof the account may use participant powers. Every HTTP equivalent of
 * the realtime content channels (request chat, direct messages, direct
 * calls, audio-circle join) mounts requireApproved, so the socket paths
 * must apply the same standing check per action and per delivery:
 * a participant denied after joining must not keep sending or receiving
 * request chat, DMs, typing, call signaling, or circle WebRTC signals
 * (SDP/ICE carries network addresses) over the socket.
 */
export interface WsActorStanding {
  approval_status: string | null;
  is_suspended: boolean | null;
  trust_score: number | null;
  deletion_status: string | null;
}

/** Mirrors requireApproved plus the requireAuth deletion/ban standing. */
export function isApprovedWsActor(user: WsActorStanding | null | undefined): boolean {
  if (!user) return false;
  if (user.approval_status !== "approved") return false;
  if (user.is_suspended) return false;
  if (user.trust_score !== null && user.trust_score !== undefined && user.trust_score <= -1) return false;
  if (user.deletion_status && user.deletion_status !== "active") return false;
  return true;
}

/**
 * Targeted realtime event types whose payload is participant content or
 * call signaling. Delivery of these is filtered to approved actors;
 * notices a denied participant still needs (cancellation settlement,
 * safety, approval decision) use other types and are unaffected.
 */
/**
 * Broadcast event types intended only for administrators. broadcast()
 * reaches every authenticated socket — including pending accounts, which
 * may register to hear their approval decision — so admin notices
 * (new-account/helper applications carrying name + email, SOS alerts,
 * report queue updates) must be audience-filtered to active approved
 * admins at dispatch, fail-closed. pool_low_balance is an admin
 * operational alert (exact balance + threshold), unlike the public
 * pool_updated refresh trigger. Targeted sends (sendToUser) are a
 * separate path: the SOS notice to the other participant is unaffected.
 */
export const ADMIN_ONLY_BROADCAST_WS_EVENT_TYPES = new Set([
  "new_account_pending",
  "new_helper_application",
  "admin_summary_update",
  "safety_sos",
  "safety_ping",
  "new_report",
  "report_reviewed",
  "pool_low_balance",
]);

/**
 * Broadcast event types carrying member activity. Presence (online /
 * busy / in-request, identity-verified) is exactly what the approved-only
 * People directory and helper lists expose over HTTP, so a pending or
 * denied socket — registered only to hear its approval decision — must
 * not receive it live either. Helper online/offline deltas are the same
 * activity signal for the approved-only helpers/online map list.
 * Audience-filtered to approved actors at dispatch, fail-closed, like
 * the admin-only set above. General refresh triggers (pool_updated,
 * request_updated) stay broadcast.
 */
export const APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES = new Set([
  "presence_update",
  "helper_online",
  "helper_offline",
]);

export const APPROVED_ONLY_WS_EVENT_TYPES = new Set([
  "chat_message",
  "direct_message",
  "typing",
  "direct_call_invite",
  "direct_call_accept",
  "direct_call_end",
  "circle_signal",
]);
