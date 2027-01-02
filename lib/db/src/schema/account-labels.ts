import { pgTable, serial, integer, text, timestamp, index, uniqueIndex } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import type { z } from "zod/v4";

/**
 * Account labels (owner-approved spec, 2027-01-02) — three layers kept
 * strictly separate in the data model and in display, because mixing them
 * is how labels become misleading:
 *
 *   Layer 1 — KIND (what the account IS): exactly one per account, stored
 *     on users.account_kind (see users.ts). Values: member | business |
 *     charity | church. Chosen at signup; changeable only through admin
 *     review. Organization accounts also record a named responsible
 *     person in users.org_responsible_user_id — never a faceless entity.
 *   Layer 2 — ROLES (what the account DOES): a set, stored here in
 *     user_roles. helper is DERIVED from covenant acceptance (users
 *     .is_helper) and sponsor from the sponsor flow — those are never
 *     granted rows; this table carries admin-granted roles (steward,
 *     scoped to one community pool; vendor; and any future grant).
 *   Layer 3 — MARKERS (what the account has PROVEN): system-granted from
 *     evidence only. verified is recorded in user_verifications;
 *     anchor_sponsor is COMPUTED on read from settled, receipt-verified
 *     underwriting (lib/sponsor-anchor) and never stored, so a refund or
 *     dispute revokes it automatically.
 *
 * Guardrails: labels are structured data, never free text and never
 * user-editable; no label or marker affects help priority, request
 * order, coverage, or standing (money-blind); the is_admin flag is never
 * a public label (staff render as a "Niakofa Team" marker instead).
 * History is kept: revocation is a timestamp on the grant row, never a
 * delete — corrections are new state, not edits to history.
 */

export const ACCOUNT_KINDS = ["member", "business", "charity", "church"] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

export const ACCOUNT_ROLES = ["helper", "steward", "sponsor", "vendor"] as const;
export type AccountRole = (typeof ACCOUNT_ROLES)[number];

/** Roles an admin may grant/revoke through user_roles (slice B surface).
 *  helper and sponsor are deliberately absent: they are earned through
 *  the covenant and the sponsor flow, never granted by admin. */
export const GRANTABLE_ACCOUNT_ROLES = ["steward", "vendor"] as const;
export type GrantableAccountRole = (typeof GRANTABLE_ACCOUNT_ROLES)[number];

export const userRolesTable = pgTable("user_roles", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").notNull(),
  // One of ACCOUNT_ROLES; at pilot only steward (pool-scoped) and vendor
  // are granted through this table.
  role: text("role").notNull(),
  // The community pool a steward appointment is scoped to; NULL for
  // unscoped roles (vendor). Steward rows must carry a scope.
  scope_community_id: integer("scope_community_id"),
  granted_by: integer("granted_by"),
  granted_at: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
  // Revocation is recorded, never deleted (audit trail, spec guardrail 5).
  revoked_at: timestamp("revoked_at", { withTimezone: true }),
  revoked_by: integer("revoked_by"),
}, (t) => [
  index("user_roles_user_idx").on(t.user_id),
  index("user_roles_role_idx").on(t.role, t.scope_community_id),
]);

export const insertUserRoleSchema = createInsertSchema(userRolesTable).omit({
  id: true,
  granted_at: true,
});
export type InsertUserRole = z.infer<typeof insertUserRoleSchema>;
export type UserRole = typeof userRolesTable.$inferSelect;

export const VERIFICATION_STATES = ["unverified", "pending", "verified"] as const;
export type VerificationState = (typeof VERIFICATION_STATES)[number];

export const userVerificationsTable = pgTable("user_verifications", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").notNull(),
  // What was verified: "account" (the org's existence/status) at pilot;
  // a role name (e.g. "vendor") for a role-scoped check later.
  subject: text("subject").notNull().default("account"),
  // One of VERIFICATION_STATES.
  state: text("state").notNull().default("unverified"),
  verified_by: integer("verified_by"),
  verified_at: timestamp("verified_at", { withTimezone: true }),
  note: text("note"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  uniqueIndex("user_verifications_user_subject_unique").on(t.user_id, t.subject),
  index("user_verifications_state_idx").on(t.state),
]);

export const insertUserVerificationSchema = createInsertSchema(userVerificationsTable).omit({
  id: true,
  created_at: true,
  updated_at: true,
});
export type InsertUserVerification = z.infer<typeof insertUserVerificationSchema>;
export type UserVerification = typeof userVerificationsTable.$inferSelect;
