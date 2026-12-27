import { integer, index, pgTable, serial, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";

/**
 * Durable audit record for every message-moderation decision.
 * message_kind: 'direct' | 'request' | 'hub'; message_id is the row id in
 * that kind's table (no FK — three source tables).
 */
export const messageModerationReviewsTable = pgTable("message_moderation_reviews", {
  id: serial("id").primaryKey(),
  message_kind: text("message_kind").notNull(),
  message_id: integer("message_id").notNull(),
  action: text("action").notNull(), // 'held' | 'flagged' | 'approved' | 'rejected'
  reason: text("reason"),
  reviewer_id: integer("reviewer_id").references(() => usersTable.id, { onDelete: "set null" }),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().default(sql`NOW()`),
}, (table) => [
  index("message_moderation_reviews_message_idx").on(table.message_kind, table.message_id),
  index("message_moderation_reviews_created_idx").on(table.created_at),
]);

export type MessageModerationReview = typeof messageModerationReviewsTable.$inferSelect;
