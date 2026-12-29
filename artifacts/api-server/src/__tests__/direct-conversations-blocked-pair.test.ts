import { readFileSync } from "node:fs";

const directMessages = readFileSync(
  new URL("../routes/direct-messages.ts", import.meta.url),
  "utf8",
);
const unreadSummary = readFileSync(
  new URL("../routes/messages-unread-summary.ts", import.meta.url),
  "utf8",
);

describe("direct conversation blocked-pair privacy", () => {
  it("hides blocked-pair conversations from the inbox list", () => {
    const listHandler = directMessages.slice(
      directMessages.indexOf('router.get("/messages/direct/conversations"'),
      directMessages.indexOf('router.get("/messages/direct/:conversationId"'),
    );
    expect(listHandler).toContain("blockedUserIds.has(otherMember.id)");
  });

  it("excludes blocked-pair senders from the direct unread count", () => {
    expect(unreadSummary).toContain("FROM direct_message_blocks dm_block");
    expect(unreadSummary).toContain("dm_block.blocked_id = m.sender_id");
    expect(unreadSummary).toContain("dm_block.blocker_id = m.sender_id");
  });
});
