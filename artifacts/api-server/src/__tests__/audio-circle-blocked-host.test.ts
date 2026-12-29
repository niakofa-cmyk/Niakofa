import { readFileSync } from "node:fs";

const audioCircles = readFileSync(
  new URL("../routes/audio-circles.ts", import.meta.url),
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
});
