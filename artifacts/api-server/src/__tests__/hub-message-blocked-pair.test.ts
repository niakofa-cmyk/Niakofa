import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

/**
 * Blocked-pair hub-message guard. Live hub delivery went to every
 * approved member of both hubs, so a member in a blocked pair with the
 * sender still received the sender's name/body live and by
 * notification. Recipients are filtered either-direction against the
 * sender before sendToUsers/notifications; lookup failure fails
 * closed to sender-only.
 */
describe("blocked-pair hub message delivery", () => {
  it("filters live recipients against the sender, fail-closed", async () => {
    const src = await fs.readFile(
      new URL("../routes/diaspora-hub-messages.ts", import.meta.url),
      "utf8",
    );
    expect(src).toContain('import { blockedUserIdsAgainst } from "../lib/user-blocks";');
    expect(src).toContain("blockedUserIdsAgainst(memberUserIds, [userId])");
    expect(src).toContain("memberUserIds.filter((id) => !blockedIds.has(id))");
    // Fail-closed default is sender-only, never the unfiltered list.
    expect(src).toContain("let recipientUserIds = [userId];");
    expect(src).not.toContain("sendToUsers(moderation.decision === \"held\" ? [userId] : memberUserIds");
    // Notifications derive from the filtered list too.
    expect(src).toContain("recipientUserIds.filter((id) => id !== userId)");
  });
});
