import { afterAll, describe, expect, it } from "@jest/globals";
import { sql } from "drizzle-orm";
import { db, pool } from "@workspace/db";

const enabled = process.env.CONTENT_MODERATION_MIGRATION_RUNTIME_TEST === "1";
const suite = enabled ? describe : describe.skip;

suite("content moderation migration on local PostgreSQL", () => {
  afterAll(async () => {
    if (enabled) await pool.end();
  });

  it("adds private moderation state to every migrated content table and the audit ledger", async () => {
    const result = await db.execute<{ table_name: string; column_name: string }>(sql`
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (
          (table_name IN (
            'direct_messages', 'diaspora_hub_messages', 'chat_messages',
            'audio_circle_messages', 'recurring_requests', 'community_stories',
            'community_story_comments', 'griot_stories', 'exchange_sparks'
          ) AND column_name IN ('moderation_status', 'moderation_reason'))
          OR table_name = 'content_moderation_audit'
        )
    `);
    const columns = new Set(result.rows.map((row) => `${row.table_name}.${row.column_name}`));
    for (const table of [
      "direct_messages", "diaspora_hub_messages", "chat_messages",
      "audio_circle_messages", "recurring_requests", "community_stories",
      "community_story_comments", "griot_stories",
    ]) {
      expect(columns.has(`${table}.moderation_status`)).toBe(true);
      expect(columns.has(`${table}.moderation_reason`)).toBe(true);
    }
    expect(columns.has("exchange_sparks.moderation_status")).toBe(true);
    for (const column of [
      "content_type", "content_id", "actor_user_id", "decision",
      "reason", "source", "created_at",
    ]) {
      expect(columns.has(`content_moderation_audit.${column}`)).toBe(true);
    }
    expect([...columns].some((entry) => /^(body|caption|message|payload)$/.test(entry.split(".").at(-1) ?? ""))).toBe(false);
    const enumResult = await db.execute<{ enumlabel: string }>(sql`
      SELECT enumlabel
      FROM pg_enum e
      INNER JOIN pg_type t ON t.oid = e.enumtypid
      WHERE t.typname = 'post_moderation_status'
    `);
    expect(enumResult.rows.map((row) => row.enumlabel)).toContain("held");
  });
});
