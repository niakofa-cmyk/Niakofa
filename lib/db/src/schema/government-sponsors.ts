import { pgTable, serial, text, integer, timestamp, index, unique } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import type { z } from "zod/v4";

/**
 * government_sponsors — applications from entities to sponsor the Niakofa
 * community pool. Follows the same approval-queue pattern as businesses.
 *
 * Migration: 0029_government_sponsors.sql; entity_type added by
 * 0217_sponsor_entity_type.sql (sponsor generalization, item 11c slice 1):
 * the sponsor model is no longer government-only — a business, faith group,
 * or individual patron can hold a sponsor identity as an entity in its own
 * right. Existing rows default to 'government', which is what they are.
 */
export const SPONSOR_ENTITY_TYPES = [
  "government",
  "business",
  "faith",
  "individual",
] as const;
export type SponsorEntityType = (typeof SPONSOR_ENTITY_TYPES)[number];

export const governmentSponsorsTable = pgTable("government_sponsors", {
  id: serial("id").primaryKey(),
  // Official entity name (e.g. "Tarrant County Health Department")
  entity_name: text("entity_name").notNull(),
  // Sponsor entity type: government | business | faith | individual
  entity_type: text("entity_type").notNull().default("government"),
  // County/region this entity represents (e.g. "Tarrant", "Dallas", "Harris")
  county: text("county").notNull(),
  // State abbreviation (e.g. "TX")
  state: text("state").notNull(),
  // Optional city
  city: text("city"),
  // Contact details
  contact_name: text("contact_name").notNull(),
  contact_email: text("contact_email").notNull(),
  contact_phone: text("contact_phone"),
  // Optional: a description of the entity and its mission
  description: text("description"),
  // Optional: URL to official entity website
  website_url: text("website_url"),
  // approval_status: pending | approved | rejected
  approval_status: text("approval_status").notNull().default("pending"),
  // Admin notes on approval/rejection
  admin_notes: text("admin_notes"),
  // User who submitted the application (must be a logged-in Niakofa user)
  submitted_by_user_id: integer("submitted_by_user_id").notNull(),
  // When the admin processed the application
  reviewed_at: timestamp("reviewed_at"),
  reviewed_by_user_id: integer("reviewed_by_user_id"),
  created_at: timestamp("created_at").defaultNow().notNull(),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("gov_sponsors_approval_status_idx").on(t.approval_status),
  index("gov_sponsors_submitted_by_idx").on(t.submitted_by_user_id),
  index("gov_sponsors_county_state_idx").on(t.county, t.state),
]);

export const insertGovernmentSponsorSchema = createInsertSchema(governmentSponsorsTable).omit({
  id: true, created_at: true, updated_at: true,
  reviewed_at: true, reviewed_by_user_id: true,
});
export type InsertGovernmentSponsor = z.infer<typeof insertGovernmentSponsorSchema>;
export type GovernmentSponsor = typeof governmentSponsorsTable.$inferSelect;

// government_sponsor_members — sponsor-side members with roles (migration
// 0219, sponsor generalization 11c slice 3). Mirrors business_members: the
// submitting user is the owner; owners invite members by email (pending
// until the invitee accepts); only ACTIVE members resolve sponsor powers
// through the civic-funding / civic sponsor lookups. Removed members keep
// their row for audit and hold no powers.
export const SPONSOR_MEMBER_ROLES = ["owner", "member"] as const;
export type SponsorMemberRole = (typeof SPONSOR_MEMBER_ROLES)[number];

export const governmentSponsorMembersTable = pgTable("government_sponsor_members", {
  id: serial("id").primaryKey(),
  government_sponsor_id: integer("government_sponsor_id").notNull(),
  user_id: integer("user_id").notNull(),
  // role: owner | member
  role: text("role").notNull().default("member"),
  // status: active | pending | removed
  status: text("status").notNull().default("active"),
  invited_by_user_id: integer("invited_by_user_id"),
  invited_at: timestamp("invited_at").defaultNow().notNull(),
  accepted_at: timestamp("accepted_at"),
  updated_at: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("gov_sponsor_members_sponsor_idx").on(t.government_sponsor_id),
  index("gov_sponsor_members_user_idx").on(t.user_id),
  unique("gov_sponsor_members_unique").on(t.government_sponsor_id, t.user_id),
]);

export const insertGovernmentSponsorMemberSchema = createInsertSchema(governmentSponsorMembersTable).omit({
  id: true, invited_at: true, updated_at: true,
});
export type InsertGovernmentSponsorMember = z.infer<typeof insertGovernmentSponsorMemberSchema>;
export type GovernmentSponsorMember = typeof governmentSponsorMembersTable.$inferSelect;
