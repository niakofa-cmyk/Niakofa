import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import {
  APPROVED_ONLY_WS_EVENT_TYPES,
  isApprovedWsActor,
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
      "typing",
      "direct_call_invite",
      "direct_call_accept",
      "direct_call_end",
      "circle_signal",
    ]) {
      expect(APPROVED_ONLY_WS_EVENT_TYPES.has(type)).toBe(true);
    }
    // Notices a denied participant still needs stay deliverable.
    for (const type of ["account_approval_decided", "request_updated", "payment_completed"]) {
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
  });
});
