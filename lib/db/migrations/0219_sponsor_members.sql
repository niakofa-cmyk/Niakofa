-- Sponsor money integrity 11(c), slice 3: sponsor-side members/roles.
-- Until now a sponsor identity belonged to the single member user who
-- submitted the application: one human held every sponsor power, and a
-- business / faith group / individual patron (entity types added by 0217)
-- could not act as an organization. This adds the membership layer,
-- mirroring business_members (owner | member, active | pending | removed):
--   owner  — the submitting user; can invite/remove members.
--   member — an active member acts for the sponsor through the same
--            civic-funding routes (budgets, receipts, allocations);
--            pending members hold no sponsor powers until they accept.
-- Existing sponsors are backfilled with their submitter as owner, so no
-- current sponsor loses access. No money logic changes: budgets, receipts,
-- allocations and the cash-backed gate are untouched.
CREATE TABLE IF NOT EXISTS "government_sponsor_members" (
  "id" serial PRIMARY KEY,
  "government_sponsor_id" integer NOT NULL,
  "user_id" integer NOT NULL,
  "role" text NOT NULL DEFAULT 'member',
  "status" text NOT NULL DEFAULT 'active',
  "invited_by_user_id" integer,
  "invited_at" timestamp NOT NULL DEFAULT now(),
  "accepted_at" timestamp,
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "gov_sponsor_members_unique"
  ON "government_sponsor_members" ("government_sponsor_id", "user_id");
CREATE INDEX IF NOT EXISTS "gov_sponsor_members_sponsor_idx"
  ON "government_sponsor_members" ("government_sponsor_id");
CREATE INDEX IF NOT EXISTS "gov_sponsor_members_user_idx"
  ON "government_sponsor_members" ("user_id");

INSERT INTO "government_sponsor_members"
  ("government_sponsor_id", "user_id", "role", "status", "accepted_at")
SELECT "id", "submitted_by_user_id", 'owner', 'active', now()
FROM "government_sponsors"
ON CONFLICT ("government_sponsor_id", "user_id") DO NOTHING;
