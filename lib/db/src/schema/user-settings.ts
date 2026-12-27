import { pgTable, serial, integer, boolean, real, text, timestamp } from "drizzle-orm/pg-core";

export const userSettingsTable = pgTable("user_settings", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").notNull().unique(),

  // Notification preferences
  notif_nearby_requests: boolean("notif_nearby_requests").notNull().default(true),
  notif_emergency: boolean("notif_emergency").notNull().default(true),
  notif_task_accepted: boolean("notif_task_accepted").notNull().default(true),
  notif_wallet_updates: boolean("notif_wallet_updates").notNull().default(true),
  notif_community_activity: boolean("notif_community_activity").notNull().default(false),
  notif_pledge_reminders: boolean("notif_pledge_reminders").notNull().default(true),
  // Optional Exchange discovery notifications. Active pickup coordination
  // remains essential and is not controlled by these flags.
  notif_exchange_activity: boolean("notif_exchange_activity").notNull().default(false),
  notif_exchange_digest: boolean("notif_exchange_digest").notNull().default(false),
  // Granular Exchange discovery filters. Defaults stay enabled so existing
  // members who already opt into Exchange activity keep the same behavior.
  notif_exchange_needs: boolean("notif_exchange_needs").notNull().default(true),
  notif_exchange_offers: boolean("notif_exchange_offers").notNull().default(true),
  notif_exchange_goods: boolean("notif_exchange_goods").notNull().default(true),
  notif_exchange_services: boolean("notif_exchange_services").notNull().default(true),
  notif_exchange_urgent_aid: boolean("notif_exchange_urgent_aid").notNull().default(true),
  // Pauses optional notifications without erasing saved category choices.
  notif_optional_paused: boolean("notif_optional_paused").notNull().default(false),
  // Coarse Exchange digest context; never an exact address or raw GPS value.
  exchange_digest_area: text("exchange_digest_area"),
  exchange_digest_timezone: text("exchange_digest_timezone"),
  // IANA zone the helper's availability windows are expressed in.
  availability_timezone: text("availability_timezone"),

  // Privacy preferences
  privacy_profile_visible: boolean("privacy_profile_visible").notNull().default(true),
  privacy_live_location: boolean("privacy_live_location").notNull().default(false),
  privacy_activity_sharing: boolean("privacy_activity_sharing").notNull().default(true),
  privacy_anonymous_giving: boolean("privacy_anonymous_giving").notNull().default(false),

  // Helper operational settings
  service_radius_miles: real("service_radius_miles").notNull().default(10),
  max_travel_miles: real("max_travel_miles").default(15),
  specialties: text("specialties"),
  // Language preference (migration 0017)
  preferred_language: text("preferred_language").notNull().default("en"),
  // Map avatar / navigation companion. Existing users remain on the original
  // Sankofa Bird when migration 0079 adds this field.
  spirit_animal: text("spirit_animal").notNull().default("sankofa_bird"),
  // The accessible blue puck is the default; Spirit Animals remain optional.
  location_marker_style: text("location_marker_style").notNull().default("puck"),

  updated_at: timestamp("updated_at").defaultNow().notNull(),
});

export type UserSettings = typeof userSettingsTable.$inferSelect;
export type InsertUserSettings = typeof userSettingsTable.$inferInsert;
