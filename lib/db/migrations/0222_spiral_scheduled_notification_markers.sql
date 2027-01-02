-- §11 item (2.10) Spirals scheduling, slice (iv): notifications.
-- Durable delivery markers on the scheduled-session row so notifications
-- are sent at most once even across restarts and multiple instances:
--   host_reminder_sent_at — the shortly-before-start reminder to the host
--   live_notified_at      — the went-live notification to RSVP'd users and
--                           space followers (slice v records the start;
--                           delivery claims this marker before sending)
-- Both are plain timestamps: a notification signup record, never a
-- standing, ranking, or rewards signal.
ALTER TABLE "audio_circle_scheduled_sessions"
  ADD COLUMN IF NOT EXISTS "host_reminder_sent_at" timestamp with time zone;
ALTER TABLE "audio_circle_scheduled_sessions"
  ADD COLUMN IF NOT EXISTS "live_notified_at" timestamp with time zone;
