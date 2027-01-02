import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import {
  ADMIN_ONLY_BROADCAST_WS_EVENT_TYPES,
  ALL_AUTHENTICATED_BROADCAST_WS_EVENT_TYPES,
  APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES,
  APPROVED_ONLY_WS_EVENT_TYPES,
  isApprovedWsActor,
  hubBroadcastPostId,
  isHubCrisisBroadcast,
  presenceBroadcastSubjectIds,
  requestBroadcastParticipantIds,
} from "../lib/ws-actor-standing";

const wsHubPath = new URL("../lib/ws-hub.ts", import.meta.url);

// Socket registration allows pending accounts so the approval-decision
// broadcast can reach them, but every HTTP equivalent of the realtime
// content channels mounts requireApproved. Before this guard, a
// participant denied after joining kept sending and receiving request
// chat over the socket (inserting chat rows), plus typing, direct-call
// signaling, and circle WebRTC signals.
describe("realtime approved-actor standing", () => {
  const approved = {
    approval_status: "approved",
    is_suspended: false,
    trust_score: 50,
    deletion_status: "active",
  };

  it("accepts only approved accounts in good standing", () => {
    expect(isApprovedWsActor(approved)).toBe(true);
    expect(isApprovedWsActor({ ...approved, trust_score: null })).toBe(true);
    expect(isApprovedWsActor({ ...approved, deletion_status: null })).toBe(true);
    expect(isApprovedWsActor({ ...approved, approval_status: "pending" })).toBe(false);
    expect(isApprovedWsActor({ ...approved, approval_status: "denied" })).toBe(false);
    expect(isApprovedWsActor({ ...approved, approval_status: null })).toBe(false);
    expect(isApprovedWsActor({ ...approved, is_suspended: true })).toBe(false);
    expect(isApprovedWsActor({ ...approved, trust_score: -1 })).toBe(false);
    expect(isApprovedWsActor({ ...approved, deletion_status: "pending_deletion" })).toBe(false);
    expect(isApprovedWsActor(null)).toBe(false);
    expect(isApprovedWsActor(undefined)).toBe(false);
  });

  it("filters delivery of participant content and call signaling only", () => {
    for (const type of [
      "chat_message",
      "direct_message",
      "hub_message",
      "circle_chat_message",
      // Spiral session activity (names/avatars, topic/description,
      // recording ids) and went-live/invite (session title, host/inviter
      // name) mirror the approved-only Spiral HTTP reads.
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
      // Story/gratitude activity (actor ids, private gratitude message)
      // and read receipts mirror the approved-only HTTP reads.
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
    ]) {
      expect(APPROVED_ONLY_WS_EVENT_TYPES.has(type)).toBe(true);
    }
    // Notices a denied participant still needs stay deliverable.
    for (const type of [
      "account_approval_decided", "request_updated", "payment_completed",
      // Spiral exit notices a removed participant still needs.
      "circle_kicked", "circle_muted", "circle_session_ended",
    ]) {
      expect(APPROVED_ONLY_WS_EVENT_TYPES.has(type)).toBe(false);
    }
  });

  it("wires the guard into inbound handlers and targeted delivery", async () => {
    const src = await fs.readFile(wsHubPath, "utf8");
    // Delivery filter runs before unified-event persistence.
    expect(src).toMatch(/APPROVED_ONLY_WS_EVENT_TYPES\.has\(event\.type\)/);
    // Inbound powers: request chat, typing, direct call, circle signal.
    expect(src.match(/isApprovedWsActorId\(senderId\)/g)).toHaveLength(2);
    expect(src).toMatch(/isApprovedWsActorId\(registeredUserId\)/);
    expect(src).toMatch(/approvedWsActorIds\(\[registeredUserId, to_user_id\]\)/);
    // Presence is member activity: register-time ONLINE and inbound
    // presence changes require approved standing, status enum-validated.
    expect(src).toMatch(/isApprovedWsActor\(currentUser\)/);
    expect(src).toMatch(/validStatuses\.includes\(status as PresenceStatus\)/);
  });

  it("keeps admin-intended broadcasts off non-admin sockets", async () => {
    for (const type of [
      "new_account_pending",
      "new_helper_application",
      "admin_summary_update",
      "safety_sos",
      "safety_ping",
      "new_report",
      "report_reviewed",
      "pool_low_balance",
    ]) {
      expect(ADMIN_ONLY_BROADCAST_WS_EVENT_TYPES.has(type)).toBe(true);
    }
    // General refresh triggers stay broadcast; the approval decision is
    // targeted to its user instead of broadcast.
    for (const type of ["pool_updated", "presence_update", "account_approval_decided"]) {
      expect(ADMIN_ONLY_BROADCAST_WS_EVENT_TYPES.has(type)).toBe(false);
    }
    const src = await fs.readFile(wsHubPath, "utf8");
    expect(src).toMatch(/ADMIN_ONLY_BROADCAST_WS_EVENT_TYPES\.has\(event\.type\)/);
    expect(src).toMatch(/isActiveApprovedAdmin\(row\)/);
    expect(src).toMatch(/audienceSockets && !audienceSockets\.has\(client\)/);
  });

  it("keeps member presence broadcasts off pending/denied sockets", async () => {
    // Presence is what the approved-only People directory exposes over
    // HTTP; a pending/denied socket must not track members live either.
    // Helper online/offline deltas are the same signal for the
    // approved-only helpers/online map list.
    for (const type of ["presence_update", "helper_online", "helper_offline"]) {
      expect(APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES.has(type)).toBe(true);
    }
    // Hub feed refresh triggers mirror the approved-only hub feed HTTP
    // reads; pending/denied sockets must not enumerate hub post activity.
    for (const type of ["hub_community_post_created", "hub_community_post_updated"]) {
      expect(APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES.has(type)).toBe(true);
    }
    // Family Legacy broadcasts mirror launch-gated /family/* HTTP; pending/
    // denied sockets must not enumerate family activity live.
    for (const type of ["family_memory_created", "family_interview_status_changed"]) {
      expect(APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES.has(type)).toBe(true);
    }
    // Financial refresh triggers (request_id survives sanitization) and
    // story expiry mirror approved-only money/story reads; pending/denied
    // sockets must not enumerate payments or stories live.
    for (const type of [
      "payout_sent", "pool_front_paid", "wallet_cashout",
      "wallet_cashout_reversed", "pledge_paid", "pledge_scheduled",
      "tip_paid", "payment_completed", "payment_refunded",
      "payouts_enabled", "payment_confirmed", "PAYMENT_CONFIRMED",
      "community_story_expired",
      // Full ranking (names/cities/trust) mirrors the launch-gated
      // GET /leaderboard; pending/denied sockets must not receive it.
      "leaderboard_update",
    ]) {
      expect(APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES.has(type)).toBe(true);
    }
    for (const type of ["pool_updated", "account_approval_decided", "crisis_update"]) {
      expect(APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES.has(type)).toBe(false);
    }
    const src = await fs.readFile(wsHubPath, "utf8");
    expect(src).toMatch(/APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES\.has\(event\.type\)/);
    expect(src).toMatch(/approvedWsActorIds\(\[\.\.\.userSockets\.keys\(\)\]\)/);
  });

  it("keeps request lifecycle broadcasts off pending/denied non-participants", async () => {
    // Request broadcasts carry title/description/status/fuzzed coords —
    // what approved-only GET /requests exposes — so pending/denied
    // sockets must not enumerate requests live either.
    for (const type of [
      "request_updated",
      "new_request",
      "REQUEST_CREATED",
      "REQUEST_ACCEPTED",
      "REQUEST_CANCELLED",
      "HELPER_MOVING",
      "HELPER_ARRIVED",
      "REQUEST_COMPLETED",
    ]) {
      expect(APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES.has(type)).toBe(true);
    }
    // Own participants are added back regardless of standing.
    expect(requestBroadcastParticipantIds("request_updated", { requester_id: 7, helper_id: 9 })).toEqual([7, 9]);
    expect(requestBroadcastParticipantIds("REQUEST_CREATED", { requester_id: 7, helper_id: null })).toEqual([7]);
    expect(requestBroadcastParticipantIds("request_updated", { requester_id: "7", helper_id: -1 })).toEqual([]);
    expect(requestBroadcastParticipantIds("presence_update", { requester_id: 7 })).toEqual([]);
    expect(requestBroadcastParticipantIds("request_updated", null)).toEqual([]);
    const src = await fs.readFile(wsHubPath, "utf8");
    expect(src).toMatch(/requestBroadcastParticipantIds\(event\.type, event\.payload\)/);
  });

  it("classifies hub crisis_update broadcasts as approved-only, global crisis stays broadcast", async () => {
    // Global crisis state (no hub_id) is admin-authored safety info and
    // stays reachable by pending sockets — the type is not in the set.
    expect(APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES.has("crisis_update")).toBe(false);
    expect(isHubCrisisBroadcast("crisis_update", { active: true, message: "Emergency", level: "warning", resources: [] })).toBe(false);
    expect(isHubCrisisBroadcast("crisis_update", { active: false })).toBe(false);
    // Hub declare/clear and hub pledge frames carry hub_id (+ name,
    // leader-authored crisis_message, or pledge amount/from_hub).
    expect(isHubCrisisBroadcast("crisis_update", { hub_id: 3, name: "Hub", is_crisis: true, crisis_message: "Flooding" })).toBe(true);
    expect(isHubCrisisBroadcast("crisis_update", { hub_id: 3, name: "Hub", is_crisis: false })).toBe(true);
    expect(isHubCrisisBroadcast("crisis_update", { hub_id: 3, name: "Hub", pledge: { from_hub: "Other", amount: 25 } })).toBe(true);
    expect(isHubCrisisBroadcast("crisis_update", { hub_id: "3" })).toBe(false);
    expect(isHubCrisisBroadcast("crisis_update", { hub_id: 0 })).toBe(false);
    expect(isHubCrisisBroadcast("crisis_update", null)).toBe(false);
    expect(isHubCrisisBroadcast("pool_updated", { hub_id: 3 })).toBe(false);
    const src = await fs.readFile(wsHubPath, "utf8");
    expect(src).toMatch(/isHubCrisisBroadcast\(event\.type, event\.payload\)/);
  });

  it("keeps presence and helper-availability broadcasts away from blocked pairs", async () => {
    // People directory / helpers-online hide blocked pairs over HTTP;
    // live presence timing, helper online/offline deltas, and the
    // identity-verified presence frame must not reach a blocked pair.
    expect(presenceBroadcastSubjectIds("presence_update", { user_id: 7, status: "ONLINE" })).toEqual([7]);
    expect(presenceBroadcastSubjectIds("presence_update", { user_id: 7, identity_verified: true })).toEqual([7]);
    expect(presenceBroadcastSubjectIds("helper_online", { id: 9 })).toEqual([9]);
    expect(presenceBroadcastSubjectIds("helper_offline", { id: 9 })).toEqual([9]);
    expect(presenceBroadcastSubjectIds("presence_update", { user_id: "7" })).toEqual([]);
    expect(presenceBroadcastSubjectIds("helper_online", { id: -1 })).toEqual([]);
    expect(presenceBroadcastSubjectIds("request_updated", { user_id: 7 })).toEqual([]);
    expect(presenceBroadcastSubjectIds("presence_update", null)).toEqual([]);
    const src = await fs.readFile(wsHubPath, "utf8");
    expect(src).toMatch(/presenceBroadcastSubjectIds\(event\.type, event\.payload\)/);
    expect(src).toMatch(/blockedUserIdsAgainst\(\[\.\.\.approvedIds\], counterpartIds\)/);
  });

  it("default-denies broadcasts: only the allowlist reaches every authenticated socket", async () => {
    // The all-authenticated allowlist is exactly the three justified
    // types: sanitized pool refresh trigger, the Nia kill-switch flag,
    // and the global crisis_update variant (hub variants are pulled
    // back to approved-only by isHubCrisisBroadcast at dispatch).
    expect([...ALL_AUTHENTICATED_BROADCAST_WS_EVENT_TYPES].sort()).toEqual([
      "crisis_update",
      "nia_status",
      "pool_updated",
    ]);
    // No admin-only or approved-only type may also be allowlisted —
    // the classifications must not contradict each other.
    for (const type of ALL_AUTHENTICATED_BROADCAST_WS_EVENT_TYPES) {
      expect(ADMIN_ONLY_BROADCAST_WS_EVENT_TYPES.has(type)).toBe(false);
      expect(APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES.has(type)).toBe(false);
    }
    // Previously unclassified member-activity types are now named
    // approved-only explicitly (trust score/tier, story creation,
    // circle session lifecycle, family story/place, gratitude body,
    // help-chain activity, helper location).
    for (const type of [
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
    ]) {
      expect(APPROVED_ONLY_BROADCAST_WS_EVENT_TYPES.has(type)).toBe(true);
    }
    // Dispatch itself is default-deny: any type outside the allowlist
    // falls into the approved-only audience branch.
    const src = await fs.readFile(wsHubPath, "utf8");
    expect(src).toMatch(/!ALL_AUTHENTICATED_BROADCAST_WS_EVENT_TYPES\.has\(event\.type\)/);
  });

  it("keeps hub feed broadcasts away from the post author's blocked pairs", async () => {
    // Hub feed reads exclude blocked-pair authors over HTTP; the live
    // created/updated refresh must resolve the post author at dispatch
    // and run the same blocked-pair filter (author keeps own frame).
    expect(hubBroadcastPostId("hub_community_post_created", { hub_id: 3, post_id: 42, change: "created" })).toBe(42);
    expect(hubBroadcastPostId("hub_community_post_updated", { hub_id: 3, post_id: 42, change: "comment" })).toBe(42);
    expect(hubBroadcastPostId("hub_community_post_updated", { hub_id: 3, post_id: "42" })).toBe(null);
    expect(hubBroadcastPostId("hub_community_post_updated", { hub_id: 3, post_id: -1 })).toBe(null);
    expect(hubBroadcastPostId("hub_community_post_updated", { hub_id: 3 })).toBe(null);
    expect(hubBroadcastPostId("presence_update", { post_id: 42 })).toBe(null);
    expect(hubBroadcastPostId("hub_community_post_created", null)).toBe(null);
    const src = await fs.readFile(wsHubPath, "utf8");
    expect(src).toMatch(/hubBroadcastPostId\(event\.type, event\.payload\)/);
    expect(src).toMatch(/hubPostAuthorIds\(hubPostId\)/);
  });
});
