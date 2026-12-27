import { integer, jsonb, pgTable, real, serial, text, timestamp, index } from "drizzle-orm/pg-core";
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
  verified_expense_cents: integer("verified_expense_cents").notNull().default(0),
  completed_share: real("completed_share").notNull().default(0),
  helper_id: integer("helper_id").references(() => usersTable.id, { onDelete: "set null" }),
  requester_id: integer("requester_id").notNull().references(() => usersTable.id, { onDelete: "restrict" }),
  reason: text("reason"),
  evidence: jsonb("evidence"),
  stripe_refund_id: text("stripe_refund_id"),
  stripe_transfer_id: text("stripe_transfer_id"),
  status: text("status").notNull().default("recorded"), // recorded | settled | failed
  notes: text("notes"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("request_cancellation_settlements_request_idx").on(t.request_id),
]);

export type RequestCancellationSettlement = typeof requestCancellationSettlementsTable.$inferSelect;
