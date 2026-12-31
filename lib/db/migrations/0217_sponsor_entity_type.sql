-- Sponsor money integrity 11(c), slice 1 (expand): generalize the sponsor
-- model beyond government. Sponsor records gain an entity_type so a local
-- business, faith group, or individual patron can hold a sponsor identity
-- as an organization in its own right, instead of being forced through a
-- government-shaped application. Existing rows are government sponsors by
-- construction, so the default backfills them exactly.
--
-- This is the expand step only: budgets, receipts, and allocations keep
-- their existing government_* tables and jurisdiction rules in this slice.
-- Sponsor-side members/roles and non-government budget semantics
-- (appropriation reference optional) are follow-up slices of item 11(c).
ALTER TABLE "government_sponsors"
  ADD COLUMN IF NOT EXISTS "entity_type" text NOT NULL DEFAULT 'government';
--> statement-breakpoint
ALTER TABLE "government_sponsors"
  DROP CONSTRAINT IF EXISTS "government_sponsors_entity_type_check";
--> statement-breakpoint
ALTER TABLE "government_sponsors"
  ADD CONSTRAINT "government_sponsors_entity_type_check"
  CHECK ("entity_type" IN ('government', 'business', 'faith', 'individual'));
