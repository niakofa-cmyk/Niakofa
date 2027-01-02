-- Account labels, slice A (owner-approved spec 2027-01-02): data model.
-- Three layers kept separate: KIND on users.account_kind (Layer 1),
-- granted ROLES in user_roles (Layer 2), VERIFICATION state in
-- user_verifications (Layer 3). Anchor Sponsor is computed on read from
-- settled receipts and is never stored. Labels are structured data —
-- never free text, never user-editable — and no label affects help
-- priority, request order, coverage, or standing (money-blind).
--
-- Backfill: the only kind the legacy signup intake (account_type,
-- migration 0016) can prove is "business"; everything else starts as
-- "member" and charity/church kinds are set through admin review
-- (slice B). "sponsor" in account_type is a role, not a kind, so it
-- backfills to member — the sponsor role itself is derived on read
-- from the sponsor flow.

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "account_kind" text NOT NULL DEFAULT 'member';
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "org_responsible_user_id" integer;

UPDATE "users" SET "account_kind" = 'business' WHERE "account_type" = 'business';

-- Layer 2 grants (steward per pool, vendor). helper comes from covenant
-- acceptance (users.is_helper) and sponsor from the sponsor flow — those
-- are derived on read and never granted rows. Revocation is a timestamp,
-- never a delete: the grant history is the audit trail.
CREATE TABLE IF NOT EXISTS "user_roles" (
  "id" serial PRIMARY KEY,
  "user_id" integer NOT NULL,
  "role" text NOT NULL,
  "scope_community_id" integer,
  "granted_by" integer,
  "granted_at" timestamp with time zone NOT NULL DEFAULT now(),
  "revoked_at" timestamp with time zone,
  "revoked_by" integer
);
CREATE INDEX IF NOT EXISTS "user_roles_user_idx" ON "user_roles" ("user_id");
CREATE INDEX IF NOT EXISTS "user_roles_role_idx" ON "user_roles" ("role", "scope_community_id");

-- Layer 3 verification records: one row per (user, subject); state is
-- unverified | pending | verified. The Verified marker asserts only
-- that the account's existence/status was checked — never 501(c)(3)
-- status or tax deductibility.
CREATE TABLE IF NOT EXISTS "user_verifications" (
  "id" serial PRIMARY KEY,
  "user_id" integer NOT NULL,
  "subject" text NOT NULL DEFAULT 'account',
  "state" text NOT NULL DEFAULT 'unverified',
  "verified_by" integer,
  "verified_at" timestamp with time zone,
  "note" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "user_verifications_user_subject_unique"
  ON "user_verifications" ("user_id", "subject");
CREATE INDEX IF NOT EXISTS "user_verifications_state_idx" ON "user_verifications" ("state");
