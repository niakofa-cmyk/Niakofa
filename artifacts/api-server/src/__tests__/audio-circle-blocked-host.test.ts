import { readFileSync } from "node:fs";

const audioCircles = readFileSync(
  new URL("../routes/audio-circles.ts", import.meta.url),
  "utf8",
);
const wsHub = readFileSync(
  new URL("../lib/ws-hub.ts", import.meta.url),
  "utf8",
);
const circleHeartbeat = readFileSync(
  new URL("../routes/circle-heartbeat.ts", import.meta.url),
  "utf8",
);
const circleRecordings = readFileSync(
  new URL("../routes/circle-recordings.ts", import.meta.url),
  "utf8",
);

describe("audio circle blocked-host privacy", () => {
  it("hides a blocked host's live room from discovery and detail", () => {
    // List discovery drops the live session (title/host/topic) when the
    // host is in a blocked pair with the viewer; the circle stays listed.
    expect(audioCircles).toContain(
      "const blockedHostIds = await blockedUserIdsAgainst(hostIds, [userId]);",
    );
    expect(audioCircles).toContain("blockedHostIds.has(live.host_id)");
    // Circle detail returns no live session/participants and session
    // detail 404s for a blocked pair (host themself exempt).
    expect(audioCircles).toContain(
      "await isBlockedBetween(req.authenticatedUserId!, live.host_id)",
    );
    expect(audioCircles).toContain(
      "await isBlockedBetween(req.authenticatedUserId!, session.host_id)",
    );
  });

  it("bars joining a blocked host's live voice room and went-live alerts", () => {
    expect(audioCircles).toContain(
      "await isBlockedBetween(userId, session.host_id)",
    );
    expect(audioCircles).toContain(
      "const blockedFollowerIds = await blockedUserIdsAgainst(",
    );
    expect(audioCircles).toContain("!blockedFollowerIds.has(f.user_id)");
  });

  it("hides blocked-pair chat history and realtime delivery in a shared room", () => {
    // A pair can block mid-session or share a third party's room, so
    // history excludes blocked senders (own messages stay) and the
    // realtime frame skips recipients blocked with the sender.
    expect(audioCircles).toContain(
      "blockedAuthorExclusion(userId, audioCircleMessagesTable.sender_id)",
    );
    expect(audioCircles).toContain(
      "await blockedUserIdsAgainst(activeParticipants.map((p) => p.user_id), [userId])",
    );
    expect(audioCircles).toContain("!blockedRecipientIds.has(id)");
  });

  it("hides blocked-pair participants and joined/reaction frames in a shared room", () => {
    // Participant rows carry name/avatar/role, so circle detail, session
    // detail, and the join response all filter blocked pairs for the
    // viewer (own row exempt via counterpart handling in the helper).
    expect(audioCircles).toContain("async function visibleParticipants");
    expect(audioCircles).toContain("await visibleParticipants(");
    expect(audioCircles).toContain(
      "participants: await visibleParticipants(activeParticipants, userId)",
    );
    // Frames naming the actor skip recipients in a blocked pair with them.
    expect(audioCircles).toContain(
      "await recipientsNotBlockedWith(otherUserIds, userId)",
    );
    expect(audioCircles).toContain(
      "await recipientsNotBlockedWith(activeParticipants.map(p => p.user_id), userId)",
    );
  });

  it("hides remaining subject-naming frames and invites from blocked pairs", () => {
    // Left/hand/role/co-host/mute/kick frames name their subject, so
    // recipients in a blocked pair with the subject are skipped; the
    // subject still receives their own frame.
    expect(audioCircles).toContain(
      "await recipientsNotBlockedWith(remaining.map(p => p.user_id), userId)",
    );
    expect(audioCircles).toContain(
      "await recipientsNotBlockedWith(activeParticipants.map(p => p.user_id), targetUserId)",
    );
    expect(
      audioCircles.split(
        "await recipientsNotBlockedWith(activeParticipants.map(p => p.user_id), parsed.data.user_id)",
      ).length - 1,
    ).toBe(5);
    expect(
      audioCircles.split(
        "await recipientsNotBlockedWith(remaining.map(p => p.user_id).concat(parsed.data.user_id), parsed.data.user_id)",
      ).length - 1,
    ).toBe(2);
    // Host transfer names both hosts; invites never reach a blocked
    // pair with the inviter or the host (silent ok, no block reveal).
    expect(audioCircles).toContain(
      "await recipientsNotBlockedWith(outcome.participantIds, [outcome.newHostId, session.host_id])",
    );
    expect(audioCircles).toContain(
      "await recipientsNotBlockedWith(activeParticipants.map(p => p.user_id), [parsed.data.user_id, actingUserId])",
    );
    expect(audioCircles).toContain(
      "await isBlockedBetween(actingUserId, parsed.data.user_id)",
    );
    expect(audioCircles).toContain(
      "await isBlockedBetween(session.host_id, parsed.data.user_id)",
    );
    // Heartbeat active-speaker and ghost-left frames name their subject.
    expect(circleHeartbeat).toContain(
      "await recipientsNotBlockedWith(otherParticipantIds, [activeSpeakerId, userId])",
    );
    expect(circleHeartbeat).toContain(
      "await recipientsNotBlockedWith(remaining.map((p) => p.user_id), [ghost.user_id])",
    );
  });

  it("never relays WebRTC signaling between a blocked pair in a shared room", () => {
    // circle_signal is the SDP/ICE relay: participant + approved checks
    // alone let a blocked pair in a third party's room (or blocking
    // mid-session) open a direct mesh peer connection. The relay must
    // check the block and fail closed before sending.
    const signalStart = wsHub.indexOf('type === "circle_signal"');
    expect(signalStart).toBeGreaterThan(-1);
    const signalBlock = wsHub.slice(signalStart, signalStart + 3000);
    expect(signalBlock).toContain(
      "blockedPair = await isBlockedBetween(registeredUserId, to_user_id);",
    );
    expect(signalBlock).toContain("if (blockedPair) return;");
    expect(signalBlock.indexOf("if (blockedPair) return;")).toBeLessThan(
      signalBlock.indexOf("sendCircleSignal(to_user_id"),
    );
  });

  it("bars recording playback for a viewer blocked with any participant", () => {
    // A recording carries every voice and cannot be redacted per listener,
    // so the recordings list hides it (host name/title/summary/URL) and
    // both playback surfaces deny it when the non-host, non-admin viewer
    // is in a blocked pair with the host or another participant.
    expect(audioCircles).toContain("const blockedRecordingIds = await blockedUserIdsAgainst(");
    expect(audioCircles).toContain("blockedRecordingIds.has(recording.host_id)");
    expect(circleRecordings).toContain("async function viewerBlockedWithSessionParticipant(");
    expect(
      circleRecordings.split("await viewerBlockedWithSessionParticipant(").length - 1,
    ).toBe(2);
    expect(circleRecordings).toContain("if (!isHost && !isAdmin && await viewerBlockedWithSessionParticipant(sessionId,");
    expect(circleRecordings).toContain("if (!isHost && !isAdmin && await viewerBlockedWithSessionParticipant(recording.session_id,");
  });

  it("keeps recording frames away from blocked-pair participants", () => {
    // Playback is barred between blocked pairs, but the recording frames
    // (authorized/consent/changed/available/status) still went to every
    // participant, revealing a recording exists and its id/status.
    expect(circleRecordings).toContain("const blockedIds = await blockedUserIdsAgainst(recipientIds, [actorId]);");
    expect(circleRecordings).toContain("allowedIds = [actorId];");
    expect(audioCircles).toContain("const recordingRecipients = await recipientsNotBlockedWith(");
    expect(audioCircles).toContain("function broadcastRecordingStatus(sessionId: number, status: string, hostId: number | null)");
    expect(audioCircles).toContain("if (hostId === null) return;");
  });

  it("keeps session-state frames away from blocked-pair participants", () => {
    // Settings carry the host's topic/description, host connected/
    // disconnected frames reveal host presence timing, and mute-all /
    // hands-lowered are moderator actions — none may reach a participant
    // in a blocked pair with the actor. circle_session_ended stays
    // deliverable to everyone as the exit notice.
    for (const frame of [
      "circle_host_reconnected",
      "circle_host_disconnected",
      "circle_hands_lowered",
      "circle_settings_updated",
    ]) {
      const at = audioCircles.indexOf(`type: "${frame}"`);
      expect(at).toBeGreaterThan(-1);
      expect(audioCircles.slice(Math.max(0, at - 200), at)).toContain(
        "recipientsNotBlockedWith(",
      );
    }
    expect(audioCircles).toContain("user_id: null, muted: true, all: true");
    const muteAll = audioCircles.indexOf("user_id: null, muted: true, all: true");
    expect(audioCircles.slice(Math.max(0, muteAll - 200), muteAll)).toContain(
      "recipientsNotBlockedWith(",
    );
    const hb = circleHeartbeat.indexOf('type: "circle_host_disconnected"');
    expect(hb).toBeGreaterThan(-1);
    expect(circleHeartbeat.slice(Math.max(0, hb - 200), hb)).toContain(
      "recipientsNotBlockedWith(remaining.map((p) => p.user_id), [session.host_id])",
    );
  });
});
