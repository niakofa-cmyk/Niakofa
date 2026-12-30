-- Persistent per-code password-reset attempt counter.
-- The attempt cap previously lived in an in-memory Map in the API
-- process (lib/password-reset-code), so any restart or redeploy reset
-- every live code's guess budget to zero and a distributed attacker
-- could wait out / force a restart to regain 5 fresh guesses against
-- the same emailed 6-digit code. Storing the counter on the users row
-- (next to the code digest itself) makes the budget survive restarts
-- and lets the verify route increment it atomically.
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_reset_attempts integer NOT NULL DEFAULT 0;
