-- Cancellation/refund settlement ledger, work-start timestamp, and arrival/no-show evidence.

ALTER TABLE "help_requests"
  ADD COLUMN IF NOT EXISTS "work_started_at" timestamp,
  ADD COLUMN IF NOT EXISTS "arrival_lat" real,
  ADD COLUMN IF NOT EXISTS "arrival_lng" real,
  ADD COLUMN IF NOT EXISTS "no_show_notified_at" timestamp;

CREATE TABLE IF NOT EXISTS "request_cancellation_settlements" (
  "id" serial PRIMARY KEY,
  "settlement_key" text NOT NULL UNIQUE,
  "request_id" integer NOT NULL REFERENCES "help_requests"("id") ON DELETE RESTRICT,
  "actor" text NOT NULL,
  "stage" text NOT NULL,
  "payment_type" text NOT NULL,
  "gross_cents" integer NOT NULL,
  "helper_payout_cents" integer NOT NULL DEFAULT 0,
  "requester_refund_cents" integer NOT NULL DEFAULT 0,
  "verified_expense_cents" integer NOT NULL DEFAULT 0,
  "completed_share" real NOT NULL DEFAULT 0,
  "helper_id" integer REFERENCES "users"("id") ON DELETE SET NULL,
  "requester_id" integer NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
  "reason" text,
  "evidence" jsonb,
  "stripe_refund_id" text,
  "stripe_transfer_id" text,
  "status" text NOT NULL DEFAULT 'recorded',
  "notes" text,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "request_cancellation_settlements_request_idx"
  ON "request_cancellation_settlements" ("request_id");
