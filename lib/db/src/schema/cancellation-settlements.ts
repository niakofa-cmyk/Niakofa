import { boolean, integer, jsonb, pgTable, real, serial, text, timestamp, index } from "drizzle-orm/pg-core";
import { requestsTable } from "./requests";
import { usersTable } from "./users";

export const requestCancellationSettlementsTable = pgTable("request_cancellation_settlements", {
  id: serial("id").primaryKey(),
  settlement_key: text("settlement_key").notNull().unique(),
  request_id: integer("request_id").notNull().references(() => requestsTable.id, { onDelete: "restrict" }),
  actor: text("actor").notNull(), // requester | helper | no_show | expired
  stage: text("stage").notNull(), // before_claim | after_claim_before_arrival | after_arrival_before_work | after_work_started | no_show
  payment_type: text("payment_type").notNull(),
  gross_cents: integer("gross_cents").notNull(),
  helper_payout_cents: integer("helper_payout_cents").notNull().default(0),
  requester_refund_cents: integer("requester_refund_cents").notNull().default(0),
  travel_reimbursement_cents: integer("travel_reimbursement_cents").notNull().default(0),
  verified_expense_cents: integer("verified_expense_cents").notNull().default(0),
  completed_share: real("completed_share").notNull().default(0),
  helper_id: integer("helper_id").references(() => usersTable.id, { onDelete: "set null" }),
  requester_id: integer("requester_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  reason: text("reason"),
  evidence: jsonb("evidence"),
  stripe_refund_id: text("stripe_refund_id"),
  stripe_transfer_id: text("stripe_transfer_id"),
  travel_stripe_transfer_id: text("travel_stripe_transfer_id"),
  status: text("status").notNull().default("recorded"), // recorded | settled | failed
  notes: text("notes"),
  evidence_due_at: timestamp("evidence_due_at"),
  evidence_closed_notified_at: timestamp("evidence_closed_notified_at"),
  reminder_due_at: timestamp("reminder_due_at"),
  reminder_sent_at: timestamp("reminder_sent_at"),
  decision_due_at: timestamp("decision_due_at"),
  disputed_cents: integer("disputed_cents").notNull().default(0),
  disputed_service_cents: integer("disputed_service_cents").notNull().default(0),
  disputed_travel_cents: integer("disputed_travel_cents").notNull().default(0),
  dispute_note: text("dispute_note"),
  dispute_submitted_at: timestamp("dispute_submitted_at"),
  dispute_decision_due_at: timestamp("dispute_decision_due_at"),
  dispute_deadline_at: timestamp("dispute_deadline_at"),
  dispute_deadline_notified_at: timestamp("dispute_deadline_notified_at"),
  dispute_awarded_to: text("dispute_awarded_to"),
  dispute_reversed_from_helper: boolean("dispute_reversed_from_helper").notNull().default(false),
  dispute_finalized_at: timestamp("dispute_finalized_at"),
  travel_stripe_refund_id: text("travel_stripe_refund_id"),
  appeal_submitted_at: timestamp("appeal_submitted_at"),
  appeal_decision_due_at: timestamp("appeal_decision_due_at"),
  appeal_decided_at: timestamp("appeal_decided_at"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("request_cancellation_settlements_request_idx").on(t.request_id),
  index("request_cancellation_settlements_deadline_idx").on(t.status, t.evidence_due_at, t.decision_due_at),
]);

export type RequestCancellationSettlement = typeof requestCancellationSettlementsTable.$inferSelect;
