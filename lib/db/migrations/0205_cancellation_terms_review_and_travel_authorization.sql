ALTER TABLE "help_requests"
  ADD COLUMN IF NOT EXISTS "cancellation_policy_version" text,
  ADD COLUMN IF NOT EXISTS "cancellation_policy_accepted_at" timestamp,
  ADD COLUMN IF NOT EXISTS "travel_authorization_required" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "travel_authorization_intent_id" text,
  ADD COLUMN IF NOT EXISTS "travel_authorization_status" text NOT NULL DEFAULT 'not_required',
  ADD COLUMN IF NOT EXISTS "travel_authorization_max_cents" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "travel_authorization_captured_cents" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "travel_authorization_expires_at" timestamp,
  ADD COLUMN IF NOT EXISTS "helper_cancelled_at" timestamp,
  ADD COLUMN IF NOT EXISTS "cancel_choice_deadline" timestamp,
  ADD COLUMN IF NOT EXISTS "rematch_deadline" timestamp;

CREATE UNIQUE INDEX IF NOT EXISTS "help_requests_travel_authorization_intent_idx"
  ON "help_requests" ("travel_authorization_intent_id")
  WHERE "travel_authorization_intent_id" IS NOT NULL;

ALTER TABLE "request_cancellation_settlements"
  ADD COLUMN IF NOT EXISTS "travel_stripe_transfer_id" text,
  ADD COLUMN IF NOT EXISTS "travel_reimbursement_cents" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "evidence_due_at" timestamp,
  ADD COLUMN IF NOT EXISTS "evidence_closed_notified_at" timestamp,
  ADD COLUMN IF NOT EXISTS "reminder_due_at" timestamp,
  ADD COLUMN IF NOT EXISTS "reminder_sent_at" timestamp,
  ADD COLUMN IF NOT EXISTS "decision_due_at" timestamp,
  ADD COLUMN IF NOT EXISTS "disputed_cents" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "disputed_service_cents" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "disputed_travel_cents" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "dispute_note" text,
  ADD COLUMN IF NOT EXISTS "dispute_submitted_at" timestamp,
  ADD COLUMN IF NOT EXISTS "dispute_decision_due_at" timestamp,
  ADD COLUMN IF NOT EXISTS "dispute_deadline_at" timestamp,
  ADD COLUMN IF NOT EXISTS "dispute_deadline_notified_at" timestamp,
  ADD COLUMN IF NOT EXISTS "dispute_awarded_to" text,
  ADD COLUMN IF NOT EXISTS "dispute_reversed_from_helper" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "dispute_finalized_at" timestamp,
  ADD COLUMN IF NOT EXISTS "travel_stripe_refund_id" text,
  ADD COLUMN IF NOT EXISTS "appeal_submitted_at" timestamp,
  ADD COLUMN IF NOT EXISTS "appeal_decision_due_at" timestamp,
  ADD COLUMN IF NOT EXISTS "appeal_decided_at" timestamp;

CREATE INDEX IF NOT EXISTS "request_cancellation_settlements_deadline_idx"
  ON "request_cancellation_settlements" ("status", "evidence_due_at", "decision_due_at");

ALTER TABLE "community_pool_ledger"
  ADD COLUMN IF NOT EXISTS "operation_key" text;

CREATE UNIQUE INDEX IF NOT EXISTS "community_pool_ledger_operation_key_idx"
  ON "community_pool_ledger" ("operation_key")
  WHERE "operation_key" IS NOT NULL;
