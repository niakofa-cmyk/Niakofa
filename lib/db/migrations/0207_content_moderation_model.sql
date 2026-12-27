ALTER TABLE direct_messages
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS moderation_reason text;

ALTER TABLE diaspora_hub_messages
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS moderation_reason text;

ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS moderation_reason text;

ALTER TABLE audio_circle_messages
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS moderation_reason text;

ALTER TABLE recurring_requests
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS moderation_reason text;

ALTER TABLE community_stories
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS moderation_reason text;

ALTER TABLE community_story_comments
  ALTER COLUMN moderation_status SET DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS moderation_reason text;

ALTER TABLE griot_stories
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS moderation_reason text;

ALTER TABLE exchange_sparks
  ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'approved';

CREATE TABLE IF NOT EXISTS content_moderation_audit (
  id serial PRIMARY KEY,
  content_type text NOT NULL,
  content_id integer,
  actor_user_id integer,
  decision text NOT NULL,
  reason text,
  source text NOT NULL DEFAULT 'automated',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS content_moderation_audit_content_idx
  ON content_moderation_audit (content_type, content_id, created_at);
CREATE INDEX IF NOT EXISTS content_moderation_audit_actor_idx
  ON content_moderation_audit (actor_user_id, created_at);
