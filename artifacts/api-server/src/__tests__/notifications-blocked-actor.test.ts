import { readFileSync } from "node:fs";

const messagesSocial = readFileSync(
  new URL("../routes/messages-social.ts", import.meta.url),
  "utf8",
);

describe("notifications blocked-actor privacy", () => {
  it("hides blocked-pair actors from the notification list and unread count", () => {
    const occurrences = messagesSocial.split(
      "blockedAuthorExclusion(userId, messageNotificationsTable.actor_user_id)",
    ).length - 1;
    // One for the list query, one for the unread-count query, so the
    // badge never counts a notification the list will not show.
    expect(occurrences).toBe(2);
  });
});
