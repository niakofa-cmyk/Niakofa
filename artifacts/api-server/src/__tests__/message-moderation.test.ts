import { readFileSync } from "node:fs";
import { moderateMessageText, isMessageVisibleTo, isMessageKind, HELD_MESSAGE_NOTICE } from "../lib/message-moderation";

describe("message moderation (hold-only-flagged)", () => {
  it("approves ordinary messages immediately", () => {
    expect(moderateMessageText("See you at the porch at 5, thanks!"))
      .toEqual({ status: "approved", reason: null, held: false });
    expect(moderateMessageText("")).toEqual({ status: "approved", reason: null, held: false });
  });

  it("holds illegal-service messages undelivered", () => {
    const r = moderateMessageText("can you buy me drugs tonight");
    expect(r.status).toBe("held");
    expect(r.held).toBe(true);
  });

  it("soft-flags spam/caps live as pending, not held", () => {
    const spam = moderateMessageText("call me 555-123-4567");
    expect(spam.status).toBe("pending");
    expect(spam.held).toBe(false);
    expect(moderateMessageText("PLEASE COME HELP ME MOVE THIS COUCH TODAY").held).toBe(false);
  });

  it("held/rejected visible only to sender and admin", () => {
    const held = { moderation_status: "held", sender_id: 7 };
    expect(isMessageVisibleTo(held, 7)).toBe(true);
    expect(isMessageVisibleTo(held, 8)).toBe(false);
    expect(isMessageVisibleTo(held, 8, true)).toBe(true);
    expect(isMessageVisibleTo({ moderation_status: "rejected", sender_id: 7 }, 8)).toBe(false);
    expect(isMessageVisibleTo({ moderation_status: "pending", sender_id: 7 }, 8)).toBe(true);
    expect(isMessageVisibleTo({ moderation_status: "approved", sender_id: 7 }, 8)).toBe(true);
  });

  it("validates message kinds and carries legal notice", () => {
    expect(isMessageKind("direct")).toBe(true);
    expect(isMessageKind("request")).toBe(true);
    expect(isMessageKind("hub")).toBe(true);
    expect(isMessageKind("email")).toBe(false);
    expect(HELD_MESSAGE_NOTICE).toContain("911");
    expect(HELD_MESSAGE_NOTICE).toContain("not been delivered");
  });

  it("wires held gating into every message path", () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
    const direct = read("../routes/direct-messages.ts");
    expect(direct).toContain("moderateMessageText(body)");
    expect(direct).toContain("held ? [senderId] : [senderId, recipientId]");
    expect(direct).toContain("if (!held) await createMessageNotification");
    const requests = read("../routes/requests.ts");
    expect(requests).toContain("moderateMessageText(body)");
    const hub = read("../routes/diaspora-hub-messages.ts");
    expect(hub).toContain("held ? [userId] : recipientUserIds");
    const ws = read("../lib/ws-hub.ts");
    expect(ws).toContain("moderateMessageText(safeBody)");
    const unread = read("../routes/messages-unread-summary.ts");
    expect(unread.match(/moderation_status IN \('approved', 'pending'\)/g)).toHaveLength(3);
    const admin = read("../routes/admin-message-moderation.ts");
    expect(admin).toContain("/admin/messages/flagged");
    expect(admin).toContain("messageModerationReviewsTable");
    const migration = read("../../../../lib/db/migrations/0207_message_moderation.sql");
    expect(migration).toContain("message_moderation_reviews");
    expect(migration).toContain("DEFAULT 'approved'");
  });
});
