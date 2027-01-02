-- §11 item (2.10) Spirals scheduling, slice (i): data + API.
-- A scheduled session is an announced future broadcast inside an existing
-- persistent Spiral space (audio_circles). It carries the same host-facing
-- fields a live start accepts (title, description, topic, audio/video
-- format via video_enabled, speaker limit, recording-allowed toggle) plus
-- the start time, stored as timestamptz (UTC) — clients render local time.
-- Lifecycle: scheduled -> started (the live session id is recorded on the
-- row) | cancelled (host, while upcoming) | expired (unstarted past its
-- grace window). RSVPs are a notification signup only ("notify me") —
-- never a standing, ranking, or rewards signal — one row per user.
-- host_id is SET NULL on host-account deletion, mirroring
-- audio_circle_sessions, so one account removal cannot wipe the record.
CREATE TABLE IF NOT EXISTS "audio_circle_scheduled_sessions" (
  "id" serial PRIMARY KEY,
  "circle_id" integer NOT NULL REFERENCES "audio_circles"("id") ON DELETE cascade,
  "host_id" integer REFERENCES "users"("id") ON DELETE set null,
  "title" text NOT NULL,
  "description" text,
  "topic" text,
  "video_enabled" boolean NOT NULL DEFAULT false,
  "max_speakers" integer NOT NULL DEFAULT 13,
  "recording_allowed" boolean NOT NULL DEFAULT false,
  "scheduled_start_at" timestamp with time zone NOT NULL,
  "status" text NOT NULL DEFAULT 'scheduled',
  "started_session_id" integer REFERENCES "audio_circle_sessions"("id") ON DELETE set null,
  "cancelled_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "audio_circle_scheduled_sessions_circle_idx"
  ON "audio_circle_scheduled_sessions" ("circle_id");
CREATE INDEX IF NOT EXISTS "audio_circle_scheduled_sessions_host_idx"
  ON "audio_circle_scheduled_sessions" ("host_id");
CREATE INDEX IF NOT EXISTS "audio_circle_scheduled_sessions_status_start_idx"
  ON "audio_circle_scheduled_sessions" ("status", "scheduled_start_at");

CREATE TABLE IF NOT EXISTS "audio_circle_scheduled_rsvps" (
  "id" serial PRIMARY KEY,
  "scheduled_session_id" integer NOT NULL REFERENCES "audio_circle_scheduled_sessions"("id") ON DELETE cascade,
  "user_id" integer NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "audio_circle_scheduled_rsvps_session_user_uidx"
  ON "audio_circle_scheduled_rsvps" ("scheduled_session_id", "user_id");
CREATE INDEX IF NOT EXISTS "audio_circle_scheduled_rsvps_user_idx"
  ON "audio_circle_scheduled_rsvps" ("user_id");
CREATE INDEX IF NOT EXISTS "audio_circle_scheduled_rsvps_session_idx"
  ON "audio_circle_scheduled_rsvps" ("scheduled_session_id");
