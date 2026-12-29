import { promises as fs } from "node:fs";
import { jest, describe, it, expect, beforeAll } from "@jest/globals";
import type {
  messageNotificationPush as MessageNotificationPush,
  messageNotificationRequiresApprovedRecipient as MessageNotificationRequiresApprovedRecipient,
} from "../lib/message-notifications.js";

jest.unstable_mockModule("@workspace/db", () => ({
  db: {},
  messageNotificationsTable: {},
  usersTable: {},
}));
jest.unstable_mockModule("../lib/ws-hub.js", () => ({ sendToUser: jest.fn() }));
jest.unstable_mockModule("../lib/user-blocks.js", () => ({
  isBlockedBetween: jest.fn(async () => false),
}));
jest.unstable_mockModule("../lib/logger.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

let messageNotificationPush: typeof MessageNotificationPush;
let messageNotificationRequiresApprovedRecipient: typeof MessageNotificationRequiresApprovedRecipient;
beforeAll(async () => {
  ({
    messageNotificationPush,
    messageNotificationRequiresApprovedRecipient,
  } = await import("../lib/message-notifications.js"));
});

describe("messageNotificationPush", () => {
  it("pushes direct and hub messages on the always-on messages class", () => {
    expect(messageNotificationPush({
      type: "chat", title: "New message from Ana", body: "On my way",
      actionUrl: "/messages/direct/9",
    })).toEqual({
      title: "New message from Ana", body: "On my way",
      url: "/messages/direct/9", urgency: "normal", notifType: "messages",
    });
    expect(messageNotificationPush({
      type: "hub_message", title: "New Hub message", body: "Hello",
      actionUrl: "/messages?mode=hub&conversation=3",
    })?.notifType).toBe("messages");
  });

  it("pushes incoming calls at high urgency so a closed app still rings", () => {
    expect(messageNotificationPush({
      type: "call", title: "Incoming voice call",
      body: "Open Messages to answer the call.", actionUrl: "/messages/direct/9",
    })?.urgency).toBe("high");
  });

  it("does not double-push types that already have their own channel", () => {
    for (const type of ["exchange", "story_reaction", "story_share", "story_mention", "community", "system"] as const) {
      expect(messageNotificationPush({ type, title: "T", body: "B", actionUrl: "/x" })).toBeNull();
    }
  });

  it("drops non-root-relative action URLs and truncates long text", () => {
    const push = messageNotificationPush({
      type: "chat", title: "x".repeat(200), body: "y".repeat(200),
      actionUrl: "https://example.com/phish",
    });
    expect(push?.url).toBeUndefined();
    expect(push?.title).toHaveLength(160);
    expect(push?.body).toHaveLength(160);

    const protocolRelative = messageNotificationPush({
      type: "chat", title: "New message", body: "Open the app",
      actionUrl: "//example.com/phish",
    });
    expect(protocolRelative?.url).toBeUndefined();
  });
});

// Chat/hub/call bodies are participant-content previews (the message
// text itself). The notification center HTTP is requireApproved and
// the realtime message channels are approved-only, so the stored row,
// live socket frame, and web push must not deliver previews to a
// pending/denied/suspended recipient.
describe("messageNotificationRequiresApprovedRecipient", () => {
  it("gates participant-content previews only", () => {
    for (const type of ["chat", "hub_message", "call"] as const) {
      expect(messageNotificationRequiresApprovedRecipient(type)).toBe(true);
    }
    // Notices about the recipient's own listings/activity keep their
    // existing audience (Exchange hold/expiry/safety, story, system).
    for (const type of ["exchange", "story", "story_reaction", "story_share", "story_mention", "community", "system"] as const) {
      expect(messageNotificationRequiresApprovedRecipient(type)).toBe(false);
    }
  });

  it("checks recipient standing before storing or sending the preview", async () => {
    const src = await fs.readFile(
      new URL("../lib/message-notifications.ts", import.meta.url),
      "utf8",
    );
    const gate = src.indexOf("recipientMayReceivePreview(input.userId)");
    const insert = src.indexOf("db.insert(messageNotificationsTable)");
    expect(gate).toBeGreaterThan(-1);
    expect(insert).toBeGreaterThan(gate);
    // Same standing rule as requireApproved / realtime delivery, and
    // the lookup fails closed.
    expect(src).toMatch(/isApprovedWsActor\(recipient\)/);
    expect(src).toMatch(/standing lookup failed — preview notification skipped/);
  });
});

// The list hides blocked-pair actors, but creation must too: the row,
// live socket frame, and web push carry the actor's title/body.
describe("blocked-pair notification creation guard", () => {
  it("checks the block before storing or sending, system actor exempt, fail closed", async () => {
    const src = await fs.readFile(
      new URL("../lib/message-notifications.ts", import.meta.url),
      "utf8",
    );
    const gate = src.indexOf("actorBlockedWithRecipient(input.userId, input.actorUserId)");
    const insert = src.indexOf("db.insert(messageNotificationsTable)");
    expect(gate).toBeGreaterThan(-1);
    expect(insert).toBeGreaterThan(gate);
    expect(src).toMatch(/if \(actorUserId == null\) return false/);
    expect(src).toMatch(/isBlockedBetween\(userId, actorUserId\)/);
    expect(src).toMatch(/block lookup failed — notification skipped/);
  });
});
