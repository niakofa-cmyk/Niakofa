-- §11 item (2.10) Spirals scheduling, slice (v): lifecycle.
-- expired_at records when an unstarted scheduled session passed its
-- start-time grace window and expired (status flips to "expired" in the
-- same update — the transition is the durable claim, so the host notice
-- and RSVP release happen at most once across restarts and instances).
-- A plain timestamp: a lifecycle record, never a standing signal.
ALTER TABLE "audio_circle_scheduled_sessions"
  ADD COLUMN IF NOT EXISTS "expired_at" timestamp with time zone;
