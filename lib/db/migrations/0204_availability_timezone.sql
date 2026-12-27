-- Helper availability gets its own timezone, separate from the Exchange digest's.
ALTER TABLE "user_settings"
  ADD COLUMN IF NOT EXISTS "availability_timezone" text;

-- Backfill only members who have availability windows. The shared column held
-- their browser timezone, so it is the best available value for them.
UPDATE "user_settings" s
SET "availability_timezone" = s."exchange_digest_timezone"
WHERE s."availability_timezone" IS NULL
  AND s."exchange_digest_timezone" IS NOT NULL
  AND EXISTS (SELECT 1 FROM "helper_availability" h WHERE h."user_id" = s."user_id");
