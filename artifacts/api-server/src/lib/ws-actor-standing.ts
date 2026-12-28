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
export const APPROVED_ONLY_WS_EVENT_TYPES = new Set([
  "chat_message",
  "direct_message",
  "typing",
  "direct_call_invite",
  "direct_call_accept",
  "direct_call_end",
  "circle_signal",
]);
