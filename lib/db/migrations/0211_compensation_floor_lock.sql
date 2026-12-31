-- Payment redesign item 1 (adopted 2026-12-30): lock the compensation
-- floor on the request at posting time. Until now the floor was recomputed
-- live at completion from the CURRENT pool settings (flat minimum + hourly
-- rate, scaled by category), so an admin changing those settings between
-- posting and completion silently moved what a posted task was worth —
-- the exact drift the secured-funding redesign forbids (only the floor in
-- force when the requester posted may govern that request's top-up).
-- The column is nullable: rows posted before this migration keep NULL and
-- completion falls back to the live computation for them.
ALTER TABLE help_requests ADD COLUMN IF NOT EXISTS compensation_floor_amount real;
