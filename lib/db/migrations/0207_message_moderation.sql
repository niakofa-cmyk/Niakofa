-- Message moderation (hold-only-flagged, approved 2026-12-27): additive only.
-- Existing messages default to 'approved' so history stays visible.
ALTER TABLE "direct_messages"
  ADD COLUMN IF NOT EXISTS "moderation_status" text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS "moderation_reason" text,
  ADD COLUMN IF NOT EXISTS "moderation_reviewed_by" integer REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "moderation_reviewed_at" timestamptz;

ALTER TABLE "chat_messages"
  ADD COLUMN IF NOT EXISTS "moderation_status" text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS "moderation_reason" text,
  ADD COLUMN IF NOT EXISTS "moderation_reviewed_by" integer REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "moderation_reviewed_at" timestamptz;

ALTER TABLE "diaspora_hub_messages"
  ADD COLUMN IF NOT EXISTS "moderation_status" text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS "moderation_reason" text,
  ADD COLUMN IF NOT EXISTS "moderation_reviewed_by" integer REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "moderation_reviewed_at" timestamptz;

CREATE INDEX IF NOT EXISTS "direct_messages_moderation_idx"
  ON "direct_messages" ("moderation_status", "created_at");
CREATE INDEX IF NOT EXISTS "chat_messages_moderation_idx"
  ON "chat_messages" ("moderation_status", "sent_at");
CREATE INDEX IF NOT EXISTS "diaspora_hub_messages_moderation_idx"
  ON "diaspora_hub_messages" ("moderation_status", "created_at");

CREATE TABLE IF NOT EXISTS "message_moderation_reviews" (
  "id" serial PRIMARY KEY,
  "message_kind" text NOT NULL,
  "message_id" integer NOT NULL,
  "action" text NOT NULL,
  "reason" text,
  "reviewer_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "message_moderation_reviews_message_idx"
  ON "message_moderation_reviews" ("message_kind", "message_id");
CREATE INDEX IF NOT EXISTS "message_moderation_reviews_created_idx"
  ON "message_moderation_reviews" ("created_at");
