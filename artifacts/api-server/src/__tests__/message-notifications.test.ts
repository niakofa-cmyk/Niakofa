import { jest, describe, it, expect, beforeAll } from "@jest/globals";
import type { messageNotificationPush as MessageNotificationPush } from "../lib/message-notifications.js";

jest.unstable_mockModule("@workspace/db", () => ({
  db: {},
  messageNotificationsTable: {},
}));
jest.unstable_mockModule("../lib/ws-hub.js", () => ({ sendToUser: jest.fn() }));
jest.unstable_mockModule("../lib/logger.js", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

let messageNotificationPush: typeof MessageNotificationPush;
beforeAll(async () => {
  ({ messageNotificationPush } = await import("../lib/message-notifications.js"));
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
