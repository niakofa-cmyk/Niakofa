import { index, integer, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Durable, content-free audit of automated and administrator moderation
 * decisions. Content IDs intentionally have no foreign key so audit rows
 * survive later content retention or account cleanup.
 */
export const contentModerationAuditTable = pgTable("content_moderation_audit", {
  id: serial("id").primaryKey(),
  content_type: text("content_type").notNull(),
  content_id: integer("content_id"),
  actor_user_id: integer("actor_user_id"),
  decision: text("decision").notNull(),
  reason: text("reason"),
  source: text("source").notNull().default("automated"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("content_moderation_audit_content_idx").on(table.content_type, table.content_id, table.created_at),
  index("content_moderation_audit_actor_idx").on(table.actor_user_id, table.created_at),
]);

export type ContentModerationAudit = typeof contentModerationAuditTable.$inferSelect;
