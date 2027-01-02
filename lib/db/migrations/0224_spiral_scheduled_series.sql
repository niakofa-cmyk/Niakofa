-- §11 item (2.10) Spirals scheduling, slice (vi): recurring series.
-- A weekly series is a set of ordinary scheduled-session rows sharing a
-- series_id (a UUID minted at creation); series_index is the 1-based
-- occurrence number inside the series. Each occurrence keeps its own
-- RSVP / notification / lifecycle handling — the series columns are a
-- grouping record only, never a standing or rewards signal. Sessions
-- scheduled without recurrence keep both columns NULL.
ALTER TABLE "audio_circle_scheduled_sessions"
  ADD COLUMN IF NOT EXISTS "series_id" text;
ALTER TABLE "audio_circle_scheduled_sessions"
  ADD COLUMN IF NOT EXISTS "series_index" integer;
CREATE INDEX IF NOT EXISTS "audio_circle_scheduled_sessions_series_idx"
  ON "audio_circle_scheduled_sessions" ("series_id");
