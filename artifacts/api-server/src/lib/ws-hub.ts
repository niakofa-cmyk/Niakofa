/**
 * Niakofa WebSocket Hub
 *
 * Manages all realtime connections with:
 *   - Standardized event types (REQUEST_CREATED, etc.)
 *   - Typed event payload interfaces for compile-time correctness
 *   - Per-user socket registry for targeted sends
 *   - Room-based broadcasting (sendToRequestParticipants)
 *   - Batch multi-user sends (sendToUsers)
 *   - Presence system (ONLINE / OFFLINE / BUSY / AVAILABLE / IN_REQUEST)
 *   - Per-IP connection limits (max 10 sockets per IP)
 *   - Reconnect cooldown (1 new connection / 2s per IP)
 *   - Server-initiated heartbeat (30s ping, 10s timeout to respond)
 *   - Hub metrics for admin health endpoint
 */
import { type WebSocketServer, WebSocket } from "ws";
import { createPathWebSocketServer } from "./path-websocket-server";
import type { IncomingMessage, Server as HttpServer } from "http";
import { logger } from "./logger";
import { logHandledFailure } from "./handled-failure";
import { verifyToken } from "../middlewares/auth";
import { db, chatMessagesTable, requestsTable, usersTable, directConversationMembersTable, directConversationsTable, directMessageBlocksTable, hubCommunityPostsTable } from "@workspace/db";
import { moderatePostText, moderationStorage } from "./post-moderation";
import { recordContentModerationEvent } from "./content-moderation-audit";
import { and, eq, inArray, or } from "drizzle-orm";
import { ADMIN_ONLY_BROADCAST_WS_EVENT_TYPES, ALL_AUTHENTICATED_BROADCAST_WS_EVENT_TYPES, APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES, APPROVED_ONLY_WS_EVENT_TYPES, hubBroadcastPostId, isApprovedWsActor, isHubCrisisBroadcast, presenceBroadcastSubjectIds, requestBroadcastParticipantIds } from "./ws-actor-standing";
import { isActiveApprovedAdmin } from "./admin-standing";
import { buildWsOriginAllowlist, isWsOriginAllowed } from "./ws-origin";
import { sanitizeRealtimeBroadcastPayload, sanitizeTargetedRealtimePayload } from "./helper-tracking";
import { blockedUserIdsAgainst, isBlockedBetween, requestChatCounterpartId } from "./user-blocks";
import { socketKeysToClose, type RevalidationUserRow, type SocketAuthRecord } from "./ws-token-revalidation";
import {
  createUnifiedEvent,
  persistUnifiedEvent,
  UNIFIED_EVENT_TYPES,
  type UnifiedEventEnvelope,
  type UnifiedEventType,
} from "./unified-events.js";

// ── Standardized Niakofa Event Types ─────────────────────────────────────────
export type WsEventType =
  | "REQUEST_CREATED"
  | "REQUEST_ACCEPTED"
  | "REQUEST_CANCELLED"
  | "HELPER_MOVING"
  | "HELPER_ARRIVED"
  | "REQUEST_COMPLETED"
  | "PAYMENT_CONFIRMED"
  | "new_request"
  | "request_updated"
  | "helper_location"
  | "helper_online"
  | "helper_offline"
  | "pledge_paid"
  | "tip_paid"
  | "pledge_scheduled"
  | "leaderboard_update"
  | "trust_tier_change"
  | "new_gratitude"
  | "new_gratitude_prompt"
  | "hub_community_post_created"
  | "hub_community_post_updated"
  | "crisis_update"
  | "payment_completed"
  | "payouts_enabled"
  | "payout_sent"
  | "pool_updated"
  | "pool_front_paid"
  | "pool_low_balance"
  | "presence_update"
  | "connected"
  | "pong"
  | "ping"
  | "new_report"
  | "report_reviewed"
  | "chat_message"
  | "chat_moderation"
   | "direct_message"
  | "community_story_created"
  | "community_story_expired"
  | "community_story_viewed"
  | "community_story_reaction"
  | "community_story_shared"
  | "message_notification"
  | "hub_message"
  | "message_read"
  | "direct_call_invite"
  | "direct_call_accept"
  | "direct_call_end"
  | "typing"
  | "help_chain_joined"
  | "help_chain_left"
  // Live safety alerts during an in-person help session
  | "safety_ping"
  | "safety_sos"
  // NIA AI event types — event-driven communication bridge
  | "nia_message"
  | "nia_checkin"
  | "nia_crisis_alert"
  | "nia_memory_update"
  | "nia_typing"
  | "nia_status"
  | "nia_cost_alert"
  // Wallet cashout events — benevolence_wallet → Stripe transfer
  | "wallet_cashout"
  | "wallet_cashout_reversed"
  | "payment_refunded"
  | "payment_disputed"
  | "payment_dispute_closed"
  // Admin real-time notifications — new accounts / applications needing review
  | "new_account_pending"
  | "new_helper_application"
  | "admin_summary_update"
  // Fired when an admin approves/denies a pending account — lets the user's
  // own client react instantly if they still have the pending-approval
  // screen open, instead of relying purely on the poll button.
  | "account_approval_decided"
  // Niakofa Audio Circles — live voice/video rooms.
  | "circle_session_started"
  | "circle_session_ended"
  // Diaspora Platform — Family Vault events (scoped to family members)
  | "family_memory_created"
  | "family_interview_status_changed"
  | "family_story_created"
  | "family_place_created"
  | "circle_participant_joined"
  | "circle_participant_left"
  | "circle_hand_raised"
  | "circle_role_changed"
  | "circle_reaction"
  | "circle_recording_changed"
  | "circle_recording_authorized"
  | "circle_recording_consent_updated"
  | "circle_recording_available"
  | "circle_recording_status_updated"
  | "circle_host_disconnected"
  | "circle_host_reconnected"
  | "circle_muted"
  | "circle_chat_message"
  | "circle_hands_lowered"
  | "circle_kicked"
  // Co-host role transitions (host assigns/removes the co_host role).
  | "circle_cohost_assigned"
  | "circle_cohost_removed"
  | "circle_settings_updated"
  // Targeted at users who follow a circle when a new live session starts in
  // it — sent via sendToUser, not broadcast (see routes/audio-circles.ts).
  | "circle_went_live"
  // Sent to a specific user to invite them into a live circle session.
  | "circle_invite"
  // Sent to all participants when the host transfers ownership to a co-host.
  | "circle_host_transfer"
  // Broadcast whenever the loudest speaker changes. Clients use this to
  // highlight the active speaker tile (speaking ring, name label) without
  // running their own audio analysis on every remote stream.
  | "circle_active_speaker"
  // Sent to all when a participant's presence heartbeat is registered.
  // (No-op on most clients — only used for diagnostics / admin views.)
  | "circle_heartbeat"
  // WebRTC mesh signaling relay (offer/answer/ICE) between two specific
  // participants in the same session — see sendCircleSignal below.
  | "circle_signal"
  | "unified_event";

export interface WsEvent {
  type: WsEventType;
  payload: unknown;
  /** Shared durable identity attached to live legacy frames. */
  event_id?: string;
  occurred_at?: string;
  /** Optional producer-owned retry key for canonical durable events. */
  idempotency_key?: string;
}

// ── Typed Payload Interfaces ──────────────────────────────────────────────────
// Import these in routes for compile-time correctness on broadcast payloads.

export interface RequestEventPayload {
  id: number;
  title: string;
  status: string;
  category?: string;
  urgency?: string;
  payment_type?: string;
  requester_id: number;
  helper_id?: number | null;
  lat?: number | null;
  lng?: number | null;
  neighborhood?: string | null;
  requester_name?: string | null;
  requester_avatar?: string | null;
  helper_name?: string | null;
  distance_miles?: number | null;
  estimated_duration_min?: number | null;
  created_at?: string | Date | null;
  [key: string]: unknown;
}

export interface PresenceEventPayload {
  user_id: number;
  status: PresenceStatus;
  identity_verified?: boolean;
}

export interface PoolEventPayload {
  balance: number;
  request_id?: number;
  amount?: number;
}

export interface HelperLocationPayload {
  user_id: number;
  request_id?: number;
  lat: number;
  lng: number;
  heading?: number | null;
  speed?: number | null;
}

export interface NiaStatusPayload {
  enabled: boolean;
  last_toggled_at?: string | null;
}

export interface NiaCostAlertPayload {
  cost_usd: number;
  threshold_usd: number;
  period: string;
}

export interface HelpChainPayload {
  request_id: number;
  helper_id: number;
}

export interface PledgeEventPayload {
  user_id: number;
  request_id: number;
  amount: number;
  request_title?: string;
}

export interface LeaderboardUpdatePayload {
  user_id: number;
  help_count?: number;
  trust_score?: number;
  rank?: number;
}

export interface TrustTierChangePayload {
  user_id: number;
  old_tier?: string;
  new_tier: string;
  trust_score: number;
}

export interface CrisisUpdatePayload {
  active: boolean;
  level?: string;
  region?: string;
  message?: string;
  [key: string]: unknown;
}

export interface ReportEventPayload {
  report_id: number;
  reporter_id?: number;
  reported_user_id?: number;
  reason?: string;
  reviewed?: boolean;
}

export interface DirectMessageEventPayload {
  conversation_id: number;
  message: {
    id: number;
    conversation_id: number;
    sender_id: number;
    sender_name: string;
    sender_avatar: string | null;
    body: string;
    created_at: string | null;
    read_at: string | null;
  };
}

export interface GratitudeEventPayload {
  id: number;
  author_id?: number;
  content?: string;
  likes?: number;
  [key: string]: unknown;
}

export interface PayoutEventPayload {
  user_id: number;
  amount_cents?: number;
  stripe_transfer_id?: string;
}

export interface AdminSummaryPayload {
  pending_accounts?: number;
  pending_helpers?: number;
  open_reports?: number;
  [key: string]: unknown;
}

// ── Presence System ───────────────────────────────────────────────────────────
export type PresenceStatus = "ONLINE" | "OFFLINE" | "BUSY" | "AVAILABLE" | "IN_REQUEST";

const presenceMap = new Map<number, PresenceStatus>();

export function setPresence(userId: number, status: PresenceStatus): void {
  presenceMap.set(userId, status);
  broadcast({ type: "presence_update", payload: { user_id: userId, status } satisfies PresenceEventPayload });
}

export function getPresence(userId: number): PresenceStatus {
  return presenceMap.get(userId) ?? "OFFLINE";
}

const LEGACY_TO_UNIFIED: Record<string, UnifiedEventType | null> = {
  direct_message:"message.created", chat_message:"message.created", hub_message:"message.created", message_read:"message.read",
  message_notification:"notification.created", typing:"typing.started", presence_update:"presence.changed", request_updated:"request.updated",
  REQUEST_CREATED:"request.created", REQUEST_ACCEPTED:"request.status_changed", REQUEST_CANCELLED:"request.status_changed",
  HELPER_MOVING:"request.status_changed", HELPER_ARRIVED:"request.status_changed", REQUEST_COMPLETED:"request.status_changed",
  community_story_created:"story.created", community_story_expired:"story.expired", community_story_viewed:"story.viewed",
  community_story_reaction:"story.reaction", community_story_shared:"story.shared",
  hub_community_post_updated:"hub.updated",
  direct_call_invite:"call.invited", direct_call_accept:"call.accepted", direct_call_end:"call.ended",
  nia_message:"nia.message", nia_typing:"nia.typing", nia_status:"nia.status",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnifiedEventType(value: unknown): value is UnifiedEventType {
  return typeof value === "string" && (UNIFIED_EVENT_TYPES as readonly string[]).includes(value);
}

function createUnifiedEventFromWs(
  event: WsEvent,
  audienceUserIds: number[] = [],
): UnifiedEventEnvelope | null {
  const source = event.type === "unified_event" && isRecord(event.payload) ? event.payload : null;
  const eventType = source?.event_type ?? LEGACY_TO_UNIFIED[event.type] ?? null;
  if (!isUnifiedEventType(eventType)) return null;

  const rawPayload = source?.payload ?? event.payload;
  const payload = isRecord(rawPayload) ? rawPayload : {};
  const message = isRecord(payload.message) ? payload.message : null;
  // Keep the legacy envelope intact while making canonical message fields
  // available to every consumer (direct, request, and Hub use different
  // nested message shapes today).
  const canonicalPayload = message ? { ...payload, ...message } : payload;
  const audience = [...new Set(
    audienceUserIds.length
      ? audienceUserIds
      : (Array.isArray(source?.audience_user_ids) ? source.audience_user_ids : [
          canonicalPayload.user_id,
          canonicalPayload.recipient_id,
          canonicalPayload.requester_id,
          canonicalPayload.helper_id,
          canonicalPayload.to_user_id,
        ]).filter((id): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0),
  )];
  const kind = (typeof source?.conversation_kind === "string" ? source.conversation_kind : null)
    ?? (typeof canonicalPayload.kind === "string" ? canonicalPayload.kind : null)
    ?? (event.type === "hub_message" ? "hub"
      : event.type === "chat_message" ? "request"
        : event.type === "direct_message" ? "direct" : null);
  const conversationId = typeof source?.conversation_id === "number"
    ? source.conversation_id
    : typeof canonicalPayload.conversation_id === "number"
      ? canonicalPayload.conversation_id
      : typeof canonicalPayload.request_id === "number"
        ? canonicalPayload.request_id
        : typeof canonicalPayload.hub_id === "number" ? canonicalPayload.hub_id : null;
  const actorId = typeof source?.actor_id === "number"
    ? source.actor_id
    : typeof canonicalPayload.sender_id === "number"
      ? canonicalPayload.sender_id
      : typeof canonicalPayload.sender_user_id === "number"
        ? canonicalPayload.sender_user_id
        : typeof canonicalPayload.user_id === "number" ? canonicalPayload.user_id : null;
  const candidateEventId = typeof source?.event_id === "string" ? source.event_id : event.event_id;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const producerIdempotencyKey = typeof source?.idempotency_key === "string"
    ? source.idempotency_key
    : event.idempotency_key
      ?? (candidateEventId && !UUID_RE.test(candidateEventId) ? candidateEventId : undefined);

  return createUnifiedEvent({
    event_id: candidateEventId && UUID_RE.test(candidateEventId) ? candidateEventId : undefined,
    idempotency_key: producerIdempotencyKey,
    occurred_at: typeof source?.occurred_at === "string" ? source.occurred_at : event.occurred_at,
    event_type: eventType,
    actor_id: actorId,
    conversation_id: conversationId,
    conversation_kind: kind,
    entity_id: source?.entity_id != null
      ? String(source.entity_id)
      : canonicalPayload.id != null ? String(canonicalPayload.id) : null,
    audience_user_ids: audience,
    payload: canonicalPayload,
  });
}

async function persistUnifiedEventFromWs(
  event: WsEvent,
  audienceUserIds: number[] = [],
  unifiedOverride?: UnifiedEventEnvelope | null,
): Promise<UnifiedEventEnvelope | null> {
  const unified = unifiedOverride === undefined
    ? createUnifiedEventFromWs(event, audienceUserIds)
    : unifiedOverride;
  return unified ? persistUnifiedEvent(unified) : null;
}

// ── Per-user socket registry ──────────────────────────────────────────────────
const userSockets = new Map<number, Set<WebSocket>>();

// ── Audio Circle session participant registry ────────────────────────────────
// In-memory only (not the source of truth — audio_circle_participants in the
// DB is). This exists purely so the WS layer can authorize a circle_signal
// relay without a DB round-trip on every single ICE candidate, which can be
// chatty. Populated/cleared by routes/audio-circles.ts on join/leave/end.
const circleSessionParticipants = new Map<number, Set<number>>();

export function addCircleParticipant(sessionId: number, userId: number): void {
  if (!circleSessionParticipants.has(sessionId)) circleSessionParticipants.set(sessionId, new Set());
  circleSessionParticipants.get(sessionId)!.add(userId);
}

export function removeCircleParticipant(sessionId: number, userId: number): void {
  const set = circleSessionParticipants.get(sessionId);
  if (!set) return;
  set.delete(userId);
  if (set.size === 0) circleSessionParticipants.delete(sessionId);
}

export function clearCircleSession(sessionId: number): void {
  circleSessionParticipants.delete(sessionId);
}

export function isCircleParticipant(sessionId: number, userId: number): boolean {
  return circleSessionParticipants.get(sessionId)?.has(userId) ?? false;
}

/**
 * Approved-actor check for realtime content/signaling powers. Socket
 * registration deliberately allows pending accounts (approval-decision
 * broadcast), so chat/call/circle actions and deliveries re-check
 * standing against the database — a denial after joining takes effect
 * immediately, matching the requireApproved HTTP routes. Fails closed.
 */
async function approvedWsActorIds(userIds: number[]): Promise<Set<number>> {
  const ids = [...new Set(userIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (ids.length === 0) return new Set();
  try {
    const rows = await db
      .select({
        id: usersTable.id,
        approval_status: usersTable.approval_status,
        is_suspended: usersTable.is_suspended,
        trust_score: usersTable.trust_score,
        deletion_status: usersTable.deletion_status,
      })
      .from(usersTable)
      .where(inArray(usersTable.id, ids));
    return new Set(rows.filter((row) => isApprovedWsActor(row)).map((row) => row.id));
  } catch (err) {
    logHandledFailure("ws.actor-standing-lookup", err);
    return new Set();
  }
}

/** Connected user ids that are active approved admins. Fails closed. */
async function adminWsActorIds(userIds: number[]): Promise<Set<number>> {
  const ids = [...new Set(userIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (ids.length === 0) return new Set();
  try {
    const rows = await db
      .select({
        id: usersTable.id,
        is_admin: usersTable.is_admin,
        approval_status: usersTable.approval_status,
        is_suspended: usersTable.is_suspended,
        trust_score: usersTable.trust_score,
        deletion_status: usersTable.deletion_status,
      })
      .from(usersTable)
      .where(inArray(usersTable.id, ids));
    return new Set(rows.filter((row) => isActiveApprovedAdmin(row)).map((row) => row.id));
  } catch (err) {
    logHandledFailure("ws.admin-standing-lookup", err);
    return new Set();
  }
}

async function isApprovedWsActorId(userId: number): Promise<boolean> {
  return (await approvedWsActorIds([userId])).has(userId);
}

/**
 * Author of a hub community post, for blocked-pair filtering of the
 * post's live refresh broadcasts. Returns null on lookup failure so the
 * caller can fail closed; a missing row (post already deleted — the
 * "deleted" refresh is broadcast after the row is gone) returns an
 * empty list and the frame keeps its approved-only audience.
 */
async function hubPostAuthorIds(postId: number): Promise<number[] | null> {
  try {
    const rows = await db
      .select({ author_id: hubCommunityPostsTable.author_id })
      .from(hubCommunityPostsTable)
      .where(eq(hubCommunityPostsTable.id, postId))
      .limit(1);
    return rows.map((row) => row.author_id).filter((id) => Number.isSafeInteger(id) && id > 0);
  } catch (err) {
    logHandledFailure("ws.hub-post-author-lookup", err);
    return null;
  }
}

/**
 * Send an event to all active WebSocket connections for a specific user.
 * No-ops silently if the user has no open sockets.
 */
export function sendToUser(userId: number, event: WsEvent): Promise<boolean> {
  return sendToUsers([userId], event);
}

/**
 * Send an event to multiple users in a single pass.
 * Deduplicates — if the same userId appears twice, the event is sent once.
 */
export async function sendToUsers(userIds: number[], event: WsEvent): Promise<boolean> {
  let audience = [...new Set(userIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
  // Participant content/signaling goes only to approved actors, filtered
  // before persistence so a denied participant gets neither the live
  // frame nor a replayable unified event. Other targeted notices
  // (settlement, safety, approval) keep their existing audience.
  if (APPROVED_ONLY_WS_EVENT_TYPES.has(event.type)) {
    const approved = await approvedWsActorIds(audience);
    audience = audience.filter((id) => approved.has(id));
    if (audience.length === 0) return false;
  }
  // Targeting a user is not sufficient authorization for request coordinates:
  // request lifecycle payloads still pass through the emergency serializer.
  // Exact helper_location frames remain separately gated by their route.
  const safeEvent = { ...event, payload: sanitizeTargetedRealtimePayload(event.type, event.payload) };
  let unified = createUnifiedEventFromWs(safeEvent, audience);
  if (unified) {
    try {
      unified = await persistUnifiedEventFromWs(safeEvent, audience, unified);
    } catch (err) {
      logger.error({ err, type: safeEvent.type }, "WS durable event persistence failed; live delivery skipped");
      return false;
    }
  }
  const legacyFrame = unified
    ? { ...safeEvent, event_id: unified.event_id, occurred_at: unified.occurred_at, idempotency_key: unified.idempotency_key }
    : safeEvent;
  const frames = [JSON.stringify(legacyFrame)];
  if (unified && safeEvent.type !== "unified_event") {
    frames.push(JSON.stringify({ type: "unified_event", payload: unified }));
  }
  const seen = new Set<number>();
  for (const userId of audience) {
    if (seen.has(userId)) continue;
    seen.add(userId);
    const sockets = userSockets.get(userId);
    if (!sockets) continue;
    sockets.forEach((sock) => {
      if (sock.readyState !== WebSocket.OPEN) return;
      try {
        frames.forEach((frame) => sock.send(frame));
      } catch (err) {
        logger.warn({ err, userId, type: safeEvent.type }, "WS sendToUsers: send failed — client likely closed mid-send");
      }
    });
  }
  return true;
}

function dispatchBroadcast(
  event: WsEvent,
  audienceUserIds: number[],
  persist: boolean,
  includeUnified: boolean,
  unifiedOverride?: UnifiedEventEnvelope | null,
): Promise<boolean> {
  // Fail closed: helper tracking events never broadcast coordinates/name,
  // regardless of caller. Exact delivery is sendToUsers to matched
  // requesters only (see routes/users.ts location update).
  event = { ...event, payload: sanitizeRealtimeBroadcastPayload(event.type, event.payload) };
  return (async () => {
    let unified = unifiedOverride === undefined
    ? createUnifiedEventFromWs(event, audienceUserIds)
    : unifiedOverride;
    if (unified) {
      unified = sanitizeRealtimeBroadcastPayload("unified_event", unified) as UnifiedEventEnvelope;
    }
    if (persist && unified) {
      try {
        unified = await persistUnifiedEventFromWs(event, audienceUserIds, unified);
      } catch (err) {
        logger.error({ err, type: event.type }, "WS durable event persistence failed; broadcast skipped");
        return false;
      }
    }
    if (!wss) return true;
    // Admin-intended broadcasts go only to active approved admins, and
    // member-activity broadcasts (presence) only to approved actors —
    // never to every authenticated socket (pending accounts included).
    // Both lookups fail closed to an empty audience.
    let audienceSockets: Set<WebSocket> | null = null;
    if (ADMIN_ONLY_BROADCAST_WS_EVENT_TYPES.has(event.type)) {
      const adminIds = await adminWsActorIds([...userSockets.keys()]);
      audienceSockets = new Set();
      for (const adminId of adminIds) {
        userSockets.get(adminId)?.forEach((sock) => audienceSockets!.add(sock));
      }
    } else if (APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES.has(event.type) || isHubCrisisBroadcast(event.type, event.payload) || !ALL_AUTHENTICATED_BROADCAST_WS_EVENT_TYPES.has(event.type)) {
      // DEFAULT-DENY: a broadcast type reaches every authenticated
      // socket (pending/denied included) only when it is explicitly
      // allowlisted in ALL_AUTHENTICATED_BROADCAST_WS_EVENT_TYPES.
      // Anything else — classified approved-only, a hub crisis variant,
      // or a type nobody classified yet — is audience-filtered to
      // approved actors here, fail-closed.
      const approvedIds = await approvedWsActorIds([...userSockets.keys()]);
      // A request's own participants keep realtime updates for their
      // request even if their standing changed after joining it.
      const participantIds = requestBroadcastParticipantIds(event.type, event.payload);
      // Presence/helper-availability frames name one subject; the People
      // directory and helpers/online list hide blocked pairs over HTTP,
      // so the subject is a blocked-pair counterpart here too.
      const subjectIds = presenceBroadcastSubjectIds(event.type, event.payload);
      // Hub feed broadcasts name a post, not its author; the HTTP feed
      // hides blocked-pair authors, so resolve the author and treat
      // them as a blocked-pair counterpart too. A failed author lookup
      // fails closed: nobody receives the frame.
      const hubPostId = hubBroadcastPostId(event.type, event.payload);
      let hubAuthorIds: number[] = [];
      if (hubPostId !== null) {
        const resolved = await hubPostAuthorIds(hubPostId);
        if (resolved === null) return false;
        hubAuthorIds = resolved;
      }
      const counterpartIds = [...new Set([...participantIds, ...subjectIds, ...hubAuthorIds])];
      for (const counterpartId of counterpartIds) {
        approvedIds.add(counterpartId);
      }
      // Blocked non-participants must not receive the request row live:
      // claim/join and authenticated discovery already bar blocked
      // pairs, so the broadcast (title, description, fuzzed location)
      // would defeat the block. Participants keep their own request,
      // a presence subject keeps their own frame, and a hub post author
      // keeps their own post refresh. Lookup failure
      // fails closed to counterparts only.
      if (counterpartIds.length > 0) {
        try {
          const blockedIds = await blockedUserIdsAgainst([...approvedIds], counterpartIds);
          for (const blockedId of blockedIds) approvedIds.delete(blockedId);
        } catch (err) {
          logHandledFailure("ws.blocked-pair-lookup", err);
          for (const id of [...approvedIds]) {
            if (!counterpartIds.includes(id)) approvedIds.delete(id);
          }
        }
      }
      audienceSockets = new Set();
      for (const approvedId of approvedIds) {
        userSockets.get(approvedId)?.forEach((sock) => audienceSockets!.add(sock));
      }
    }
    const legacyFrame = unified
      ? { ...event, event_id: unified.event_id, occurred_at: unified.occurred_at, idempotency_key: unified.idempotency_key }
      : event;
    const frames = [JSON.stringify(legacyFrame)];
    if (includeUnified && unified && event.type !== "unified_event") {
      frames.push(JSON.stringify({ type: "unified_event", payload: unified }));
    }
    wss.clients.forEach((client) => {
      if (client.readyState !== WebSocket.OPEN || !authenticatedSockets.has(client)) return;
      if (audienceSockets && !audienceSockets.has(client)) return;
      try {
        frames.forEach((frame) => client.send(frame));
      } catch (err) {
        logger.warn({ err, type: event.type }, "WS broadcast: send failed for one client — skipped");
      }
    });
    return true;
  })();
}

/**
 * Canonical helper for request lifecycle events: notifies both the requester
 * and the assigned helper (when one exists) without requiring callers to
 * duplicate the null-check.
 *
 * Usage in routes replaces:
 *   sendToUser(request.requester_id, event);
 *   if (request.helper_id) sendToUser(request.helper_id, event);
 *
 * With:
 *   sendToRequestParticipants(request.requester_id, request.helper_id, event);
 */
export function sendToRequestParticipants(
  requesterId: number,
  helperId: number | null | undefined,
  event: WsEvent
): Promise<boolean> {
  const ids: number[] = [requesterId];
  if (helperId != null) ids.push(helperId);
  return sendToUsers(ids, event);
}

// ── Niakofa Audio Circles ────────────────────────────────────────────────────

export interface CircleSessionEventPayload {
  session_id: number;
  circle_id: number;
  host_id: number;
  title?: string;
  video_enabled?: boolean;
}

export interface CircleParticipantEventPayload {
  session_id: number;
  user_id: number;
  name?: string;
  avatar_url?: string | null;
  role?: "host" | "co_host" | "speaker" | "listener";
}

export interface CircleRoleChangedPayload {
  session_id: number;
  user_id: number;
  role: "host" | "co_host" | "speaker" | "listener";
  muted?: boolean;
}

export interface CircleCohostEventPayload {
  session_id: number;
  user_id: number;
}

export interface CircleWentLivePayload {
  session_id: number;
  circle_id: number;
  title: string;
  host_name?: string;
}

export interface CircleReactionPayload {
  session_id: number;
  user_id: number;
  emoji: string;
}

export interface CircleRecordingChangedPayload {
  session_id: number;
  is_recording: boolean;
  recording_url?: string | null;
}

/**
 * Relays a WebRTC signaling message (SDP offer/answer or ICE candidate)
 * from one participant directly to another specific participant in the same
 * session — this WS hub is purely a signaling relay, never a media relay.
 * Actual audio/video never passes through the server; peers connect
 * directly (mesh) once signaling completes. See lib/webrtcMesh.ts on the
 * frontend for the peer connection management this pairs with.
 */
export function sendCircleSignal(
  toUserId: number,
  payload: { session_id: number; from_user_id: number; signal: unknown }
): void {
  sendToUser(toUserId, { type: "circle_signal", payload });
}

/** Broadcasts a session-wide Audio Circle event to every listed participant. */
export function sendToCircleParticipants(userIds: number[], event: WsEvent): void {
  sendToUsers(userIds, event);
}

// ── Presence / online-status queries ─────────────────────────────────────────

/**
 * Returns true if the user has at least one open WebSocket connection.
 * Uses the socket registry (not presenceMap) for a ground-truth answer.
 */
export function isUserOnline(userId: number): boolean {
  const sockets = userSockets.get(userId);
  if (!sockets || sockets.size === 0) return false;
  for (const sock of sockets) {
    if (sock.readyState === WebSocket.OPEN) return true;
  }
  return false;
}

/**
 * Returns all user IDs that currently have at least one open connection.
 * Useful for dispatch heuristics ("prefer online helpers") and admin dashboards.
 */
export function getConnectedUserIds(): number[] {
  const ids: number[] = [];
  for (const [userId, sockets] of userSockets) {
    for (const sock of sockets) {
      if (sock.readyState === WebSocket.OPEN) {
        ids.push(userId);
        break; // only count each user once
      }
    }
  }
  return ids;
}

// ── Hub Metrics ───────────────────────────────────────────────────────────────

export interface HubMetrics {
  /** Total raw WebSocket connections (one user on two tabs = 2) */
  total_connections: number;
  /** Distinct authenticated user IDs with ≥1 open socket */
  registered_users: number;
  /** Number of user IDs currently tracked in presence map */
  presence_tracked: number;
  /** Presence distribution: how many users are in each status */
  presence_counts: Record<PresenceStatus, number>;
  /** User IDs currently online (open socket) */
  online_user_ids: number[];
}

/**
 * Returns live metrics about the WebSocket hub for the admin health endpoint.
 * All reads are O(n) over the in-memory maps — no DB calls.
 */
export function getHubMetrics(): HubMetrics {
  let totalConnections = 0;
  const onlineUserIds: number[] = [];

  for (const [userId, sockets] of userSockets) {
    let hasOpen = false;
    for (const sock of sockets) {
      if (sock.readyState === WebSocket.OPEN) {
        totalConnections++;
        hasOpen = true;
      }
    }
    if (hasOpen) onlineUserIds.push(userId);
  }

  const presenceCounts: Record<PresenceStatus, number> = {
    ONLINE: 0,
    OFFLINE: 0,
    BUSY: 0,
    AVAILABLE: 0,
    IN_REQUEST: 0,
  };
  for (const status of presenceMap.values()) {
    presenceCounts[status]++;
  }

  return {
    total_connections: totalConnections,
    registered_users: onlineUserIds.length,
    presence_tracked: presenceMap.size,
    presence_counts: presenceCounts,
    online_user_ids: onlineUserIds,
  };
}

// ── Connection protection ─────────────────────────────────────────────────────
const MAX_CONNECTIONS_PER_IP  = 10;
const RECONNECT_COOLDOWN_MS   = 2_000;  // 1 new connection per 2s per IP
const HEARTBEAT_INTERVAL_MS   = 30_000; // server pings every 30s
const HEARTBEAT_TIMEOUT_MS    = 10_000; // client must pong within 10s or gets terminated
// Auth timeout: a socket that never completes `register` within this window is
// closed. This prevents silent unauthenticated subscribers that can receive
// all platform broadcast() messages without ever supplying credentials.
const AUTH_TIMEOUT_MS = 15_000; // 15s to complete auth after connection

const ipConnectionCount = new Map<string, number>();
const ipLastConnectTime = new Map<string, number>();
const socketAlive       = new WeakMap<WebSocket, boolean>();

// WeakSet of sockets that have completed a verified `register` handshake.
// broadcast() uses this to skip unauthenticated sockets.
const authenticatedSockets = new WeakSet<WebSocket>();

// Auth record per registered socket, revalidated periodically (below) so
// logout / password change / suspension / denial / deletion / token expiry
// close live sockets instead of leaving realtime open indefinitely.
const socketAuth = new Map<WebSocket, SocketAuthRecord>();
const REVALIDATE_EVERY_HEARTBEATS = 2; // 30s heartbeat -> ~60s revalidation
let heartbeatCount = 0;
let revalidationInFlight = false;

/** Immediately close every realtime socket for a user (revocation hook). */
export function disconnectUserSockets(userId: number, reason = "Session revoked"): number {
  const sockets = userSockets.get(userId);
  if (!sockets || sockets.size === 0) return 0;
  let closed = 0;
  for (const socket of [...sockets]) {
    socketAuth.delete(socket);
    try { socket.close(1008, reason); closed++; } catch { /* already closing */ }
  }
  return closed;
}

async function revalidateSocketAuth(): Promise<void> {
  if (revalidationInFlight || socketAuth.size === 0) return;
  revalidationInFlight = true;
  try {
    const userIds = [...new Set([...socketAuth.values()].map((a) => a.userId))];
    const rows = await db.select({
      id: usersTable.id,
      approval_status: usersTable.approval_status,
      token_version: usersTable.token_version,
      is_suspended: usersTable.is_suspended,
      trust_score: usersTable.trust_score,
      deletion_status: usersTable.deletion_status,
    }).from(usersTable).where(inArray(usersTable.id, userIds));
    const rowsById = new Map<number, RevalidationUserRow>(rows.map((r) => [r.id, r]));
    for (const socket of socketKeysToClose(socketAuth, rowsById, Date.now())) {
      const auth = socketAuth.get(socket);
      socketAuth.delete(socket);
      logger.info({ userId: auth?.userId }, "WS: closing socket — auth revalidation failed");
      try { socket.close(1008, "Session revoked"); } catch { /* already closing */ }
    }
  } catch (err) {
    // Fail closed: if standing cannot be verified, realtime does not stay
    // open on unverifiable credentials. Clients reconnect and re-register.
    logHandledFailure("ws.auth-revalidation", err);
    for (const socket of [...socketAuth.keys()]) {
      socketAuth.delete(socket);
      try { socket.close(1011, "Authentication revalidation unavailable"); } catch { /* already closing */ }
    }
  } finally {
    revalidationInFlight = false;
  }
}

function getClientIp(req: IncomingMessage): string {
  const fwd = req.headers["x-forwarded-for"];
  if (fwd) return (Array.isArray(fwd) ? fwd[0] : fwd).split(",")[0]!.trim();
  return req.socket.remoteAddress ?? "unknown";
}

// ── WebSocket Server ──────────────────────────────────────────────────────────
let wss: WebSocketServer | null = null;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

const WS_ORIGIN_ALLOWLIST = buildWsOriginAllowlist();

export function initWebSocketServer(server: HttpServer): WebSocketServer {
  wss = createPathWebSocketServer(server, "/ws");

  // ── Server-initiated heartbeat: ping every 30s, terminate non-responsive sockets ──
  heartbeatTimer = setInterval(() => {
    if (!wss) return;
    wss.clients.forEach((client) => {
      if (socketAlive.get(client) === false) {
        client.terminate(); // did not respond to last ping
        return;
      }
      socketAlive.set(client, false); // reset; must pong before next cycle
      client.ping();
    });
    heartbeatCount++;
    if (heartbeatCount % REVALIDATE_EVERY_HEARTBEATS === 0) void revalidateSocketAuth();
  }, HEARTBEAT_INTERVAL_MS);

  wss.on("connection", (socket: WebSocket, req: IncomingMessage) => {
    const ip = getClientIp(req);

    // ── Origin check (production only) ─────────────────────────────────────────
    if (WS_ORIGIN_ALLOWLIST) {
      const origin = req.headers["origin"];
      if (!isWsOriginAllowed(
        Array.isArray(origin) ? origin[0] : origin,
        WS_ORIGIN_ALLOWLIST,
        process.env["NODE_ENV"] === "development",
      )) {
        logger.warn({ ip, origin }, "WS: rejected — origin not in ALLOWED_ORIGIN");
        socket.close(1008, "Origin not allowed");
        return;
      }
    }

    // ── Per-IP connection limit ───────────────────────────────────────────────
    const currentCount = ipConnectionCount.get(ip) ?? 0;
    if (currentCount >= MAX_CONNECTIONS_PER_IP) {
      logger.warn({ ip, count: currentCount }, "WS: too many connections — rejecting");
      socket.close(1008, "Too many WebSocket connections from your network. Please reload and try again.");
      return;
    }

    // ── Reconnect cooldown ────────────────────────────────────────────────────
    const lastConnect = ipLastConnectTime.get(ip) ?? 0;
    const now = Date.now();
    if (now - lastConnect < RECONNECT_COOLDOWN_MS) {
      logger.warn({ ip }, "WS: reconnecting too fast — rejecting");
      socket.close(1008, "Reconnecting too quickly. Please wait a moment before reconnecting.");
      return;
    }

    ipConnectionCount.set(ip, currentCount + 1);
    ipLastConnectTime.set(ip, now);
    socketAlive.set(socket, true);

    let registeredUserId: number | null = null;

    // AUTH TIMEOUT: give the client AUTH_TIMEOUT_MS to complete a verified
    // register handshake. If it hasn't, close the socket. This prevents silent
    // unauthenticated subscribers that never send `register` but still receive
    // every broadcast() message on the hub.
    const authTimeoutHandle = setTimeout(() => {
      if (!authenticatedSockets.has(socket)) {
        logger.warn({ ip }, "WS: auth timeout — closing unauthenticated socket");
        socket.send(JSON.stringify({ type: "error", payload: { message: "Authentication required. Please log in and reconnect." } }));
        socket.close(1008, "Authentication timeout");
      }
    }, AUTH_TIMEOUT_MS);

    logger.info({ ip, url: req.url, connections: currentCount + 1 }, "WS client connected");

    // ── Heartbeat: track pong responses ──────────────────────────────────────
    socket.on("pong", () => socketAlive.set(socket, true));

    // ── Message handler ───────────────────────────────────────────────────────
    socket.on("message", async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as WsEvent;

        if (msg.type === "ping") {
          socketAlive.set(socket, true); // client-initiated ping also counts as alive
          socket.send(JSON.stringify({ type: "pong" }));
          return;
        }

        if ((msg as { type: string }).type === "register") {
          // SECURITY: verify the Bearer token before trusting the claimed userId.
          // Without this, any WebSocket client could register as any userId and receive
          // that user's targeted push events (chat messages, payment confirmations, etc.).
          const { userId, token } = msg.payload as { userId: number; token?: string };
          if (userId && token) {
            const { userId: verifiedId, valid, tokenVersion } = verifyToken(token);
            const [currentUser] = valid && verifiedId === userId
              ? await db.select({
                  approval_status: usersTable.approval_status,
                  token_version: usersTable.token_version,
                  is_suspended: usersTable.is_suspended,
                  trust_score: usersTable.trust_score,
                  deletion_status: usersTable.deletion_status,
                })
                .from(usersTable)
                .where(eq(usersTable.id, userId))
                .limit(1)
              : [];
            // Standing mirrors requireAuth: a suspended/banned or
            // pending-deletion account must not register for targeted
            // realtime events (chat, payments) on a pre-revocation token.
            const inGoodStanding = currentUser
              && !currentUser.is_suspended
              && !(currentUser.trust_score !== null && currentUser.trust_score !== undefined
                && currentUser.trust_score <= -1)
              && (!currentUser.deletion_status || currentUser.deletion_status === "active");
            if (valid && verifiedId === userId && currentUser && inGoodStanding
              && tokenVersion !== undefined && tokenVersion === currentUser.token_version) {
              registeredUserId = userId;
              socketAuth.set(socket, {
                userId,
                tokenVersion,
                expiresAt: Number.parseInt(token.split(".")[1] ?? "", 10),
              });
              // Mark socket as authenticated so broadcast() includes it and the
              // auth timeout doesn't fire. Must be set before any broadcast call.
              authenticatedSockets.add(socket);
              clearTimeout(authTimeoutHandle);
              if (!userSockets.has(userId)) userSockets.set(userId, new Set());
              userSockets.get(userId)!.add(socket);
              // Mark user online immediately on successful registration.
              // Presence is member activity exposed by the approved-only
              // People directory, so a pending/denied socket registered
              // only to hear its approval decision must not appear online.
              if (isApprovedWsActor(currentUser)
                && (presenceMap.get(userId) === "OFFLINE" || !presenceMap.has(userId))) {
                presenceMap.set(userId, "ONLINE");
                // Broadcast presence without calling setPresence to avoid recursion;
                // the user is being registered, not yet interacting.
                broadcast({ type: "presence_update", payload: { user_id: userId, status: "ONLINE" } });
              }
              logger.info({ userId, ip }, "WS: user registered to socket");
            } else {
              logger.warn({ ip, claimedUserId: userId }, "WS: register rejected — token mismatch");
              socket.send(JSON.stringify({ type: "error", payload: { message: "Invalid token for this userId" } }));
            }
          } else if (userId && !token) {
            // SECURITY: Clients that claim a userId but don't supply a token cannot
            // be authenticated. Previously these were allowed to stay connected and
            // receive general broadcast messages — that means ANY unauthenticated
            // actor who guesses a userId could silently receive platform-wide
            // broadcasts (new requests, presence updates, leaderboard data, etc.).
            // Closing the socket forces all clients to authenticate properly.
            logger.warn({ ip, userId }, "WS: register without token — closing unauthenticated socket");
            socket.send(JSON.stringify({ type: "error", payload: { message: "Authentication required. Please reload and log in." } }));
            socket.close(1008, "Authentication token required");
          }
          return;
        }

        if ((msg as { type: string }).type === "presence") {
          // SECURITY: ignore client-supplied userId; bind status change to the
          // server-verified registeredUserId so a socket can only set presence
          // for the user it authenticated as — not for arbitrary user IDs.
          const { status } = msg.payload as { userId?: number; status?: unknown };
          const validStatuses: PresenceStatus[] = ["ONLINE", "OFFLINE", "BUSY", "AVAILABLE", "IN_REQUEST"];
          if (registeredUserId !== null && typeof status === "string"
            && validStatuses.includes(status as PresenceStatus)
            && await isApprovedWsActorId(registeredUserId)) {
            setPresence(registeredUserId, status as PresenceStatus);
          }
          return;
        }

        if ((msg as { type: string }).type === "chat_message") {
          // SECURITY: must be authenticated; bind to server-verified registeredUserId
          if (registeredUserId === null || !authenticatedSockets.has(socket)) return;
          const { request_id, body, temp_id } = msg.payload as {
            request_id?: number;
            body?: string;
            temp_id?: string;
          };
          if (!request_id || !body?.trim()) return;
          const safeBody = body.trim().slice(0, 2000);
          const senderId = registeredUserId;
          // Fire-and-forget — never block the WS message loop on DB I/O
          (async () => {
            try {
              // Look up request participants to verify sender and route reply
              const [request] = await db
                .select({ requester_id: requestsTable.requester_id, helper_id: requestsTable.helper_id })
                .from(requestsTable)
                .where(eq(requestsTable.id, request_id))
                .limit(1);
              if (!request) return;
              const isParticipant =
                request.requester_id === senderId || request.helper_id === senderId;
              if (!isParticipant) return;
              // Same approved-account gate as POST /requests/:id/messages:
              // a participant denied after joining cannot keep chatting
              // over the socket.
              if (!(await isApprovedWsActorId(senderId))) return;
              // Same blocked-pair bar as POST /requests/:id/messages: a
              // pair matched before either side blocked the other must not
              // keep messaging over the socket either. Fail closed.
              const counterpartId = requestChatCounterpartId(senderId, request.requester_id, request.helper_id);
              if (counterpartId !== null) {
                let blockedPair = true;
                try {
                  blockedPair = await isBlockedBetween(senderId, counterpartId);
                } catch {
                  blockedPair = true;
                }
                if (blockedPair) return;
              }
              const moderation = moderatePostText(safeBody);
              if (moderation.blocked) {
                await recordContentModerationEvent({
                  contentType: "request_message",
                  actorUserId: senderId,
                  decision: "blocked",
                  reason: moderation.reason,
                });
                sendToUser(senderId, {
                  type: "chat_moderation",
                  payload: { temp_id, moderation_status: "blocked" },
                });
                return;
              }
              const storedModeration = moderationStorage(moderation);

              const [sender] = await db
                .select({ name: usersTable.name, avatar_url: usersTable.avatar_url })
                .from(usersTable)
                .where(eq(usersTable.id, senderId))
                .limit(1);

              const [saved] = await db
                .insert(chatMessagesTable)
                .values({
                  request_id,
                  sender_id: senderId,
                  content: safeBody,
                  moderation_status: storedModeration.moderation_status,
                  moderation_reason: storedModeration.moderation_reason,
                })
                .returning();
              if (!saved) return;
              await recordContentModerationEvent({
                contentType: "request_message",
                contentId: saved.id,
                actorUserId: senderId,
                decision: moderation.decision,
                reason: storedModeration.moderation_reason,
              });

              const messagePayload = {
                id: String(saved.id),
                request_id,
                sender_id: senderId,
                sender_name: sender?.name ?? "Unknown",
                sender_avatar: sender?.avatar_url ?? null,
                body: safeBody,
                moderation_status: storedModeration.moderation_status,
                created_at: saved.sent_at?.toISOString() ?? new Date().toISOString(),
              };

              if (moderation.decision === "held") {
                sendToUser(senderId, {
                  type: "chat_message",
                  payload: { message: messagePayload, request_id, temp_id },
                });
              } else {
                sendToRequestParticipants(request.requester_id, request.helper_id, {
                  type: "chat_message",
                  payload: { message: messagePayload, request_id, temp_id },
                });
              }

              // Send read-receipt prompt back to sender so InAppChat knows it was saved
              // (the echo above already replaces the optimistic message via temp_id match)
              logger.debug({ request_id, senderId, msgId: saved.id }, "WS chat_message saved + routed");
            } catch (err) {
              logger.warn({
                errorName: err instanceof Error ? err.name : typeof err,
                senderId,
                request_id,
              }, "WS chat_message: DB error");
            }
          })();
          return;
        }

        if (
          (msg as { type: string }).type === "direct_call_invite" ||
          (msg as { type: string }).type === "direct_call_accept" ||
          (msg as { type: string }).type === "direct_call_end"
        ) {
          if (registeredUserId === null || !authenticatedSockets.has(socket)) return;
          const eventType = (msg as { type: string }).type as "direct_call_invite" | "direct_call_accept" | "direct_call_end";
          const payload = msg.payload as {
            conversation_id?: number;
            to_user_id?: number;
            call_id?: string;
            mode?: "voice" | "video";
          };
          const conversationId = Number(payload.conversation_id);
          const toUserId = Number(payload.to_user_id);
          const callId = typeof payload.call_id === "string" ? payload.call_id : "";
          const mode = payload.mode === "video" ? "video" : payload.mode === "voice" ? "voice" : null;
          if (!Number.isSafeInteger(conversationId) || conversationId <= 0 || !Number.isSafeInteger(toUserId) || toUserId <= 0 || !/^[A-Za-z0-9_-]{12,80}$/.test(callId) || !mode || toUserId === registeredUserId) return;
          // Direct messages and the call-token route require an approved
          // account; call signaling over the socket must too.
          if (!(await isApprovedWsActorId(registeredUserId))) return;

          const [conversation] = await db.select({ id: directConversationsTable.id })
            .from(directConversationsTable)
            .innerJoin(
              directConversationMembersTable,
              eq(directConversationMembersTable.conversation_id, directConversationsTable.id),
            )
            .where(and(
              eq(directConversationsTable.id, conversationId),
              eq(directConversationsTable.status, "active"),
              eq(directConversationMembersTable.user_id, registeredUserId),
            ))
            .limit(1);
          if (!conversation) return;

          const [targetMember] = await db.select({ user_id: directConversationMembersTable.user_id })
            .from(directConversationMembersTable)
            .where(and(
              eq(directConversationMembersTable.conversation_id, conversationId),
              eq(directConversationMembersTable.user_id, toUserId),
            ))
            .limit(1);
          if (!targetMember) return;

          const [block] = await db.select({ blocker_id: directMessageBlocksTable.blocker_id })
            .from(directMessageBlocksTable)
            .where(or(
              and(eq(directMessageBlocksTable.blocker_id, registeredUserId), eq(directMessageBlocksTable.blocked_id, toUserId)),
              and(eq(directMessageBlocksTable.blocker_id, toUserId), eq(directMessageBlocksTable.blocked_id, registeredUserId)),
            ))
            .limit(1);
          if (block) return;

          sendToUser(toUserId, {
            type: eventType,
            payload: {
              conversation_id: conversationId,
              from_user_id: registeredUserId,
              call_id: callId,
              mode,
            },
          });
          return;
        }

        if ((msg as { type: string }).type === "circle_signal") {
          // SECURITY: sender must be authenticated, and both sender and
          // target must currently be registered participants of this exact
          // session — this is a pure relay, the server never inspects or
          // stores the SDP/ICE payload itself.
          if (registeredUserId === null || !authenticatedSockets.has(socket)) return;
          const { session_id, to_user_id, signal } = msg.payload as {
            session_id?: number;
            to_user_id?: number;
            signal?: unknown;
          };
          if (!session_id || !to_user_id || signal === undefined) return;
          if (!isCircleParticipant(session_id, registeredUserId) || !isCircleParticipant(session_id, to_user_id)) {
            logger.warn(
              { session_id, from: registeredUserId, to: to_user_id },
              "WS circle_signal: rejected — sender or target not a registered participant"
            );
            return;
          }
          // Joining a session required an approved account; a denial
          // after joining stops WebRTC signaling (SDP/ICE) both ways.
          const approvedActors = await approvedWsActorIds([registeredUserId, to_user_id]);
          if (!approvedActors.has(registeredUserId) || !approvedActors.has(to_user_id)) return;
          // A blocked pair can share a third party's room (or block
          // mid-session): never relay SDP/ICE between them, or the mesh
          // peer connection (direct audio and IP exposure via ICE
          // candidates) defeats the block. Fail closed on lookup error.
          let blockedPair = true;
          try {
            blockedPair = await isBlockedBetween(registeredUserId, to_user_id);
          } catch {
            blockedPair = true;
          }
          if (blockedPair) return;
          sendCircleSignal(to_user_id, { session_id, from_user_id: registeredUserId, signal });
          return;
        }

        if ((msg as { type: string }).type === "typing") {
          // Route typing indicator to the other participant.
          // SECURITY: sender must be authenticated AND a verified participant of the
          // stated request_id — same participant check used by chat_message above.
          if (registeredUserId === null || !authenticatedSockets.has(socket)) return;
          const { request_id } = msg.payload as { request_id?: number };
          if (!request_id) return;
          const senderId = registeredUserId;
          // Non-blocking lookup
          (async () => {
            try {
              const [request] = await db
                .select({ requester_id: requestsTable.requester_id, helper_id: requestsTable.helper_id })
                .from(requestsTable)
                .where(eq(requestsTable.id, request_id))
                .limit(1);
              if (!request) return;
              // Enforce participant check — sender must be requester or assigned helper
              const isParticipant =
                request.requester_id === senderId || request.helper_id === senderId;
              if (!isParticipant) return;
              if (!(await isApprovedWsActorId(senderId))) return;
              // Route to the OTHER participant only, and never across a
              // block: typing reveals live activity to a blocked pair.
              // Fail closed on lookup error.
              const otherId = requestChatCounterpartId(senderId, request.requester_id, request.helper_id);
              if (otherId) {
                let blockedPair = true;
                try {
                  blockedPair = await isBlockedBetween(senderId, otherId);
                } catch {
                  blockedPair = true;
                }
                if (blockedPair) return;
                sendToUser(otherId, {
                  type: "typing" as WsEventType,
                  payload: { sender_id: senderId, request_id },
                });
              }
            } catch (err) {
              logHandledFailure("ws.typing-indicator-lookup", err);
            }
          })();
          return;
        }
      } catch (err) {
        // Malformed or unsupported frames are ignored; log only a safe reason.
        logHandledFailure("ws.message-handler", err);
      }
    });

    // ── Cleanup on close ──────────────────────────────────────────────────────
    socket.on("close", () => {
      // Cancel the auth timeout to prevent firing after close
      clearTimeout(authTimeoutHandle);
      const remaining = Math.max(0, (ipConnectionCount.get(ip) ?? 1) - 1);
      // Delete from map when count reaches 0 to prevent unbounded map growth
      if (remaining === 0) {
        ipConnectionCount.delete(ip);
      } else {
        ipConnectionCount.set(ip, remaining);
      }
      // Clean up reconnect cooldown entry after the window has passed
      const lastConnectTs = ipLastConnectTime.get(ip) ?? 0;
      if (Date.now() - lastConnectTs > RECONNECT_COOLDOWN_MS * 2) {
        ipLastConnectTime.delete(ip);
      }
      socketAlive.delete(socket);
      socketAuth.delete(socket);

      if (registeredUserId !== null) {
        const sockets = userSockets.get(registeredUserId);
        if (sockets) {
          sockets.delete(socket);
          if (sockets.size === 0) {
            userSockets.delete(registeredUserId);
            presenceMap.set(registeredUserId, "OFFLINE");
            broadcast({ type: "presence_update", payload: { user_id: registeredUserId, status: "OFFLINE" } });
          }
        }
      }

      logger.info({ ip, remaining }, "WS client disconnected");
    });

    socket.on("error", (err) => logger.warn({ err }, "WS socket error"));

    socket.send(
      JSON.stringify({
        type: "connected",
        payload: {
          message: "Niakofa live channel active — Help Today. Pay It Forward Tomorrow.",
          heartbeat_interval_ms: HEARTBEAT_INTERVAL_MS,
        },
      })
    );
  });

  return wss;
}

export function stopHeartbeat(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

// ── Broadcast ─────────────────────────────────────────────────────────────────

export function broadcast(event: WsEvent): Promise<boolean> {
  return dispatchBroadcast(event, [], true, true);
}

/**
 * Broadcast an event only to WebSocket clients that have completed auth
 * (i.e. sent a valid "register" message with a verified token).
 *
 * Use this instead of broadcast() for any events that carry user-identifiable
 * data (leaderboard entries with names/cities, etc.) so unauthenticated sockets
 * cannot receive the payload even though they may be connected.
 *
 * Implementation: iterate the userSockets registry (populated on successful
 * token verification in the "register" handler) rather than wss.clients, so
 * only verified sockets are reached.
 */
export function broadcastToAuthenticated(event: WsEvent): Promise<boolean> {
  return dispatchBroadcast(event, getConnectedUserIds(), true, true);
}

/**
 * Sends the same request event under both the standardized type and the legacy
 * type. When they are the same, only a single message is sent.
 *
 * Use this for request lifecycle events that older frontend versions may still
 * listen for under the legacy name (e.g. REQUEST_CREATED + new_request).
 */
export function broadcastRequestEvent(
  standardType: WsEventType,
  legacyType: WsEventType,
  payload: unknown
): Promise<boolean> {
  const standardEvent = { type: standardType, payload };
  const unified = createUnifiedEventFromWs(standardEvent, []);
  return (async () => {
    const delivered = await dispatchBroadcast(standardEvent, [], true, true, unified);
    if (standardType !== legacyType && delivered) {
      await dispatchBroadcast({ type: legacyType, payload }, [], false, false, unified);
    }
    return delivered;
  })();
}

// ── NIA AI Event Helpers ──────────────────────────────────────────────────────

/**
 * Emit a NIA AI event to a specific user via WebSocket.
 * Used for real-time status updates, typing indicators, and message delivery.
 */
export function sendNiaEventToUser(userId: number, type: WsEventType, payload: unknown): void {
  sendToUser(userId, { type, payload });
}

/**
 * Broadcast a NIA AI event to all connected clients.
 * Used for global status updates, cost alerts, and system-wide NIA notifications.
 */
export function broadcastNiaEvent(type: WsEventType, payload: unknown): void {
  broadcast({ type, payload });
}

/**
 * Type guard for NIA AI event types.
 */
export function isNiaEventType(type: string): type is WsEventType {
  return [
    "nia_message",
    "nia_checkin",
    "nia_crisis_alert",
    "nia_memory_update",
    "nia_typing",
    "nia_status",
    "nia_cost_alert",
  ].includes(type);
}

// Suppress unused-variable warning for HEARTBEAT_TIMEOUT_MS — it documents
// the intended client-side SLA even though the server enforces it via the
// alive WeakMap + terminate() call in the heartbeat timer above.
void (HEARTBEAT_TIMEOUT_MS satisfies number);
