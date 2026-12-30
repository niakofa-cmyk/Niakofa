-- Payout P1 arrival gate (policy adopted 2026-12-30): record the server-side
-- arrival evidence verdict on the request row at the /arrived transition.
-- Until now arrival_lat/arrival_lng blindly copied the helper's last stored
-- location with no freshness, accuracy, or distance check, so a stale or
-- far-away stored ping looked identical to a verified on-site arrival.
-- The verdict is recorded, not (yet) blocking: the adopted fallback for a
-- failed GPS gate (arrival photo / requester code) does not exist yet, and
-- the payout-release state machine (P3) is the consumer that may hold
-- release on an unverified verdict.
ALTER TABLE help_requests ADD COLUMN IF NOT EXISTS arrival_evidence_status text;
ALTER TABLE help_requests ADD COLUMN IF NOT EXISTS arrival_distance_m real;
ALTER TABLE help_requests ADD COLUMN IF NOT EXISTS arrival_fix_age_seconds integer;
