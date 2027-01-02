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
 * the admin-only set above. General refresh triggers (pool_updated)
 * stay broadcast.
 *
 * Request lifecycle broadcasts carry the (sanitized) request row —
 * title, description, category, status, fuzzed coordinates — which is
 * exactly what the approved-only GET /requests discovery read exposes
 * over HTTP, so they are approved-only too. The request's own
 * participants are added back at dispatch (see
 * requestBroadcastParticipantIds): HTTP detail reads already let a
 * participant read their own request regardless of standing.
 */
export const REQUEST_BROADCAST_WS_EVENT_TYPES = new Set([
  "request_updated",
  "new_request",
  "REQUEST_CREATED",
  "REQUEST_ACCEPTED",
  "REQUEST_CANCELLED",
  "HELPER_MOVING",
  "HELPER_ARRIVED",
  "REQUEST_COMPLETED",
]);

/**
 * The ONLY broadcast event types that reach every authenticated socket,
 * pending/denied accounts included. This is the default-deny allowlist:
 * dispatchBroadcast treats every broadcast type NOT in this set (and not
 * admin-only) as approved-only, so a newly added event type fails closed
 * instead of silently reaching sockets that registered only to hear
 * their approval decision. Membership here must be justified per type:
 *   - pool_updated: sanitized refresh trigger only (amounts/identity are
 *     stripped at dispatch); clients refetch over gated HTTP.
 *   - nia_status: the admin Nia kill-switch flag ({enabled, source,
 *     toggled_at}) — a global availability flag with no member data;
 *     pending clients must learn Nia is off too.
 *   - crisis_update: ONLY the global variant (admin-authored safety
 *     information, 911/211/988). The hub variant is reclassified
 *     approved-only by isHubCrisisBroadcast at dispatch, which takes
 *     precedence over this allowlist.
 * Server control frames (connected/pong) are sent per-socket, never via
 * broadcast(), so they need no entry here.
 */
export const ALL_AUTHENTICATED_BROADCAST_WS_EVENT_TYPES = new Set([
  "pool_updated",
  "nia_status",
  "crisis_update",
]);

export const APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES = new Set([
  "presence_update",
  "helper_online",
  "helper_offline",
  // Hub community feed refresh triggers (hub_id/post_id/change, plus the
  // reaction and its count) mirror the approved-only hub feed reads over
  // HTTP (GET /community/hubs/:hubId/feed mounts requireApproved), so a
  // pending/denied socket must not enumerate hub post activity live.
  "hub_community_post_created",
  "hub_community_post_updated",
  // Family Legacy is launch-gated over HTTP (launch-gate FAMILY_LEGACY on
  // /family/*) and deferred to last; its broadcasts carry
  // family_id/memory_id/author_id and interview status, so pending/denied
  // sockets must not enumerate family activity live either.
  "family_memory_created",
  "family_interview_status_changed",
  // Financial broadcasts are sanitized to refresh triggers at dispatch
  // (helper-tracking strips amount/identity/Stripe ids, request_id
  // stays), but they still enumerate which requests just paid, tipped,
  // refunded, or cashed out — member money activity a pending/denied
  // socket must not track live. Full notices go targeted via
  // sendToUsers and are unaffected. Story expiry likewise mirrors the
  // approved-only GET /community/stories read (story_ids).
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
  "community_story_expired",
  // Leaderboard updates carry the full ranking — real names, cities,
  // neighborhoods, avatars, trust scores, tier changes — which the
  // launch-gated GET /leaderboard withholds from non-admins while
  // REWARDS is off. broadcastToAuthenticated still reaches pending/
  // denied sockets (registered to hear their approval decision), so
  // when rewards return the live ranking must stay approved-only too.
  "leaderboard_update",
  // Member-activity types that predate the classification sets. They are
  // named here explicitly so the classification is auditable, even
  // though the default-deny dispatch would now catch them anyway:
  // trust-tier changes carry a member's trust score/tier; story-created
  // mirrors the approved-only GET /community/stories read (expiry is
  // already above); circle session start/end and help-chain join/leave
  // enumerate member session/request activity; family story/place
  // mirror the launch-gated /family/* reads like the family types
  // above; new_gratitude carries the full private gratitude post;
  // helper_location is stripped to {} for broadcasts by the sanitizer,
  // and stays approved-only as defense in depth.
  "trust_tier_change",
  "community_story_created",
  "circle_session_started",
  "circle_session_ended",
  "family_story_created",
  "family_place_created",
  "new_gratitude",
  "help_chain_joined",
  "help_chain_left",
  "helper_location",
  ...REQUEST_BROADCAST_WS_EVENT_TYPES,
]);

/**
 * Hub-shaped crisis_update broadcasts. The crisis_update type is shared:
 * the global crisis state (routes/crisis.ts — active/message/level/
 * resources, admin-authored safety information with 911/211/988) must
 * reach every authenticated socket, pending accounts included, so the
 * type itself stays out of APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES. The
 * hub variants (routes/griot.ts declare/clear, hub pledge in griot.ts
 * and its Stripe webhook confirmation) instead carry a hub_id plus the
 * hub's name, a leader-authored crisis_message, or pledge amounts —
 * Diaspora hub activity whose HTTP reads (GET /griot/hubs, village
 * pulse) are authenticated-member surfaces. Those frames are
 * approved-only at dispatch, classified by payload shape here.
 */
export function isHubCrisisBroadcast(type: string, payload: unknown): boolean {
  if (type !== "crisis_update") return false;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const hubId = (payload as Record<string, unknown>).hub_id;
  return Number.isSafeInteger(hubId) && (hubId as number) > 0;
}

/**
 * Post id of a hub community feed broadcast. The hub feed reads over
 * HTTP exclude blocked-pair authors (blockedAuthorExclusion on every
 * hub feed/comment read), so a blocked pair must not receive the post
 * author's live created/updated refresh either — it enumerates exactly
 * the post activity the HTTP read hides, and the refetch it triggers
 * would come back empty. The payload deliberately carries no author
 * (refresh trigger only), so dispatch resolves the author from the
 * post row and treats that author as the blocked-pair counterpart.
 */
export function hubBroadcastPostId(type: string, payload: unknown): number | null {
  if (type !== "hub_community_post_created" && type !== "hub_community_post_updated") return null;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const id = (payload as Record<string, unknown>).post_id;
  return Number.isSafeInteger(id) && (id as number) > 0 ? (id as number) : null;
}

/** Participant ids entitled to a request broadcast even if not approved. */
export function requestBroadcastParticipantIds(type: string, payload: unknown): number[] {
  if (!REQUEST_BROADCAST_WS_EVENT_TYPES.has(type)) return [];
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const record = payload as Record<string, unknown>;
  const ids: number[] = [];
  for (const key of ["requester_id", "helper_id"]) {
    const id = record[key];
    if (Number.isSafeInteger(id) && (id as number) > 0 && !ids.includes(id as number)) {
      ids.push(id as number);
    }
  }
  return ids;
}

/**
 * Subject ids of presence/helper-availability broadcasts. The People
 * directory and helpers/online list hide blocked pairs over HTTP, so a
 * blocked pair must not receive the subject's live presence timing,
 * helper online/offline deltas, or identity-verified moment either.
 * Dispatch filters the approved audience against these ids (the subject
 * keeps their own frame), failing closed to the subject only.
 */
export function presenceBroadcastSubjectIds(type: string, payload: unknown): number[] {
  const key = type === "presence_update" ? "user_id"
    : type === "helper_online" || type === "helper_offline" ? "id"
    : null;
  if (!key) return [];
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const id = (payload as Record<string, unknown>)[key];
  return Number.isSafeInteger(id) && (id as number) > 0 ? [id as number] : [];
}

export const APPROVED_ONLY_WS_EVENT_TYPES = new Set([
  "chat_message",
  "direct_message",
  // Hub and circle chat carry message bodies to a participant list built
  // at send time; a member denied/suspended after joining must stop
  // receiving them (and stop landing in the persisted replay audience),
  // exactly like request/DM chat above.
  "hub_message",
  "circle_chat_message",
  // Spiral session activity is the same participant content: joined/left
  // carries name + avatar, settings carry topic/description, recording
  // frames carry recording ids/status, and went-live/invite carry the
  // session title, topic, and host/inviter name to followers and invitees
  // whose standing was never checked. Spiral discovery, detail, and join
  // mount requireApproved over HTTP, so a participant denied/suspended
  // after joining (or a denied follower/invitee) must stop receiving
  // these live too. Exit notices a removed participant still needs —
  // circle_kicked, circle_muted, circle_session_ended — stay deliverable.
  "circle_participant_joined",
  "circle_participant_left",
  "circle_reaction",
  "circle_active_speaker",
  "circle_hand_raised",
  "circle_hands_lowered",
  "circle_role_changed",
  "circle_cohost_assigned",
  "circle_cohost_removed",
  "circle_host_transfer",
  "circle_host_disconnected",
  "circle_host_reconnected",
  "circle_settings_updated",
  "circle_recording_authorized",
  "circle_recording_consent_updated",
  "circle_recording_changed",
  "circle_recording_status_updated",
  "circle_recording_available",
  "circle_went_live",
  "circle_invite",
  // Story/gratitude activity and read receipts are member content too:
  // story viewed/reaction/shared carry the actor's user id (reaction also
  // the reaction), new_gratitude carries the full private post incl. its
  // message, and message_read enumerates conversation read state. Their
  // HTTP surfaces (stories, gratitude, DM/request/hub reads) mount
  // requireApproved, so an author/recipient denied or suspended after the
  // fact must stop receiving them live and in replay. Approval-decision,
  // moderation, settlement, and safety notices stay deliverable.
  "community_story_viewed",
  "community_story_reaction",
  "community_story_shared",
  "new_gratitude",
  "message_read",
  "typing",
  "direct_call_invite",
  "direct_call_accept",
  "direct_call_end",
  "circle_signal",
]);
