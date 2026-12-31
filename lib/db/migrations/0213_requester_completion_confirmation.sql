-- Payout P3 release state machine, slice 1 (policy adopted 2026-12-30):
-- record the requester's confirmation of completion. The adopted release
-- policy is requester-confirm + 24h auto-release backstop (with a
-- silence threshold: larger amounts never release on silence alone —
-- they need confirmation or an admin check by the 72h deadline).
-- Until now nothing recorded whether the requester had confirmed, so a
-- release decision had no confirmation signal to consume. The column is
-- nullable: completions before this migration keep NULL (= not yet
-- confirmed), and POST /requests/:id/confirm-completion stamps it.
ALTER TABLE help_requests ADD COLUMN IF NOT EXISTS requester_confirmed_at timestamp;
