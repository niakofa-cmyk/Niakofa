import { readFileSync } from "node:fs";

const migration = readFileSync(new URL("../../../../lib/db/migrations/0207_content_moderation_model.sql", import.meta.url), "utf8");
const auditSchema = readFileSync(new URL("../../../../lib/db/src/schema/content-moderation-audit.ts", import.meta.url), "utf8");
const auditWriter = readFileSync(new URL("../lib/content-moderation-audit.ts", import.meta.url), "utf8");
const moderationRoutes = readFileSync(new URL("../routes/content-moderation.ts", import.meta.url), "utf8");
const storyRoutes = readFileSync(new URL("../routes/community-stories.ts", import.meta.url), "utf8");
const directMessageRoutes = readFileSync(new URL("../routes/direct-messages.ts", import.meta.url), "utf8");
const communityHubRoutes = readFileSync(new URL("../routes/community-hub-feed.ts", import.meta.url), "utf8");
const requestRoutes = readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");
const griotRoutes = readFileSync(new URL("../routes/griot.ts", import.meta.url), "utf8");
const adminUi = readFileSync(new URL("../../../pay-it-forward/src/pages/admin.tsx", import.meta.url), "utf8");
const waiver = readFileSync(new URL("../../../pay-it-forward/src/components/WaiverModal.tsx", import.meta.url), "utf8");
const requestPage = readFileSync(new URL("../../../pay-it-forward/src/pages/request-new.tsx", import.meta.url), "utf8");

describe("content moderation release contract", () => {
  it("adds idempotent review state and keeps content out of the audit ledger", () => {
    for (const table of [
      "direct_messages", "diaspora_hub_messages", "chat_messages", "audio_circle_messages",
      "recurring_requests", "community_stories", "griot_stories",
    ]) {
      expect(migration).toContain(`ALTER TABLE ${table}`);
      expect(migration).toContain("ADD COLUMN IF NOT EXISTS moderation_status");
      expect(migration).toContain("ADD COLUMN IF NOT EXISTS moderation_reason");
    }
    expect(migration).toContain("ALTER TABLE community_story_comments");
    expect(migration).toContain("ADD COLUMN IF NOT EXISTS moderation_reason");
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS content_moderation_audit");
    expect(auditSchema).toContain('pgTable("content_moderation_audit"');
    expect(auditSchema).not.toMatch(/body|caption|message|payload/i);
    expect(auditWriter).not.toMatch(/input\.(?:body|caption|message|payload)/);
    expect(auditWriter).toContain("errorName: error instanceof Error ? error.name : typeof error");
  });

  it("provides an admin-only queue and keeps held content private until approval", () => {
    expect(moderationRoutes).toMatch(/router\.get\("\/admin\/content-moderation\/queue", requireAuth, requireAdmin\(\)/);
    expect(moderationRoutes).toContain("moderation_status IN ('held', 'pending')");
    expect(moderationRoutes).toContain("moderation_status = 'approved' AND moderation_reason IS NOT NULL");
    expect(moderationRoutes).toContain('if (approved) await deliverApprovedMessage(contentType, id)');
    expect(adminUi).toContain("/api/admin/content-moderation/queue");
    expect(adminUi).toContain("/resolve");
    expect(adminUi).toContain("Held from public");
    expect(storyRoutes).toContain("story.author_user_id !== userId && !viewer.is_admin");
    expect(storyRoutes).toContain('eq(communityStoriesTable.moderation_status, "approved")');
    expect(directMessageRoutes).toContain('eq(directMessagesTable.moderation_status, "approved")');
    expect(communityHubRoutes).toContain("!(isAuthor || isAdmin)");
    expect(griotRoutes).toContain("!isAuthor && !isAdmin");
    expect(requestRoutes).toContain("isNotNull(requestsTable.moderation_reason)");
    expect(moderationRoutes).toContain("created_at::timestamptz AS created_at");
  });

  it("keeps moderation-approved delivery away from blocked pairs with the sender", () => {
    // Approval releases held content, but every delivery branch must
    // filter recipients in a blocked pair with the sender (either
    // direction), matching the live DM/request-chat/circle-chat sends.
    expect(moderationRoutes).toContain('import { blockedUserIdsAgainst } from "../lib/user-blocks"');
    expect(moderationRoutes).toContain("async function recipientsNotBlockedWithSender(");
    expect(moderationRoutes).toContain("await blockedUserIdsAgainst(userIds, [senderId])");
    // direct_message, request_message, hub_message, circle_message, gratitude
    expect(moderationRoutes.match(/recipientsNotBlockedWithSender\(/g)).toHaveLength(6);
    expect(moderationRoutes).toContain("message.sender_user_id,");
    expect(moderationRoutes).toContain("post.author_id,");
    expect(moderationRoutes).toContain("if (helperRecipient === undefined) return;");
    // No unfiltered delivery of an approved message body remains.
    expect(moderationRoutes).not.toContain("sendToCircleParticipants(activeRows.map");
    expect(moderationRoutes).not.toContain("const recipients = members.map");
  });

  it("shows the approved safety, moderation, appeal, and location disclosures", () => {
    for (const text of [
      "2026-12",
      "not Niakofa employees or agents",
      "lawfully and safely",
      "passwords, account credentials, or one-time codes",
      "support@niakofa.com",
      "Exact request location",
      "do not inspect every",
      "does not constitute legal advice",
      "qualified attorney review",
    ]) {
      const combined = `${waiver}\n${requestPage}`.toLowerCase();
      expect(combined).toContain(text.toLowerCase());
    }
    expect(requestPage).toContain("call 911");
    expect(requestPage).toContain("does not guarantee screening");
  });
});
