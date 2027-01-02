import { pgTable, serial, integer, text, boolean, timestamp, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { communitiesTable } from "./communities";
import { cityNeighborhoodsTable } from "./city-neighborhoods";
import { usersTable } from "./users";

/**
 * Niakofa Audio Circles — live voice (optionally video) rooms.
 *
 * Scoped by city_key, the same normalized key city_neighborhoods already
 * uses — so every city that already has (or will generate) a neighborhood
 * list automatically has a place for each neighborhood's circle, with no
 * separate "which counties exist" bookkeeping. neighborhood_id is null for
 * the one city-wide circle every city_key also gets.
 *
 * community_id is a best-effort link to the county/community pool (for
 * civic tie-ins later) — left null when no matching communities row exists
 * yet for this city, since most cities won't have one.
 *
 * A circle is the permanent "channel"; audio_circle_sessions are the
 * individual live episodes hosted inside it — like a recurring call-in show
 * having many individual broadcasts.
 */
export const audioCirclesTable = pgTable("audio_circles", {
  id:              serial("id").primaryKey(),
  city_key:        text("city_key").notNull(),
  city_display:    text("city_display").notNull(),
  // Null = the one city-wide circle for this city_key.
  neighborhood_id: integer("neighborhood_id").references(() => cityNeighborhoodsTable.id, { onDelete: "cascade" }),
  community_id:    integer("community_id").references(() => communitiesTable.id, { onDelete: "set null" }),
  name:            text("name").notNull(),
  created_at:      timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("audio_circles_city_key_idx").on(t.city_key),
  index("audio_circles_neighborhood_idx").on(t.neighborhood_id),
]);

/**
 * A single live (or ended) broadcast inside a circle. Only one session per
 * circle can be status="live" at a time — enforced in the route via a
 * compare-and-swap, same pattern as the request "claim" endpoint elsewhere
 * in this app.
 */
export const audioCircleSessionsTable = pgTable("audio_circle_sessions", {
  id:              serial("id").primaryKey(),
  circle_id:       integer("circle_id").notNull().references(() => audioCirclesTable.id, { onDelete: "cascade" }),
  // FIX (data-loss audit): was onDelete "cascade" — deleting the host's
  // account deleted this session row, which in turn cascade-deleted every
  // OTHER participant's row in audio_circle_participants (that table
  // cascades from session_id). One host account removal was silently
  // wiping an entire circle conversation and everyone else's participation
  // history along with it — collateral damage to users who did nothing.
  // "set null" preserves the session/recording/transcript; host_id just
  // becomes an orphaned reference instead of taking the room down with it.
  host_id:         integer("host_id").references(() => usersTable.id, { onDelete: "set null" }),
  title:           text("title").notNull(),
  description:     text("description"),   // optional session description (set at start, never updated)
  topic:           text("topic"),          // optional topic/category tag (e.g. "Safety", "Education")
  status:          text("status").notNull().default("live"), // live | ended
  video_enabled:   boolean("video_enabled").notNull().default(false),
  // Media publishing policy is independent from the participant role:
  // "open" lets any active participant publish mic/camera, while "moderated"
  // preserves the stage approval workflow. Camera remains user-initiated.
  media_publish_policy: text("media_publish_policy").notNull().default("open"),
  is_recording:    boolean("is_recording").notNull().default(false),
  recording_url:   text("recording_url"), // set once the host stops recording and it's uploaded
  // Recording lifecycle: none | recording | processing | ready | failed
  recording_status: text("recording_status").notNull().default("none"),
  recording_duration_seconds: integer("recording_duration_seconds"),
  recording_size_bytes: integer("recording_size_bytes"),
  transcript:      text("transcript"),
  ai_summary:      text("ai_summary"),
  chapter_markers: jsonb("chapter_markers"),
  // Host-configurable speaker limit (4 / 8 / 12 / 13 / 18 / 24).
  // 13 = historic default (host + 12 speakers). Max enforced server-side in /promote.
  max_speakers:    integer("max_speakers").notNull().default(13),
  // Host-configurable toggles, enforced server-side.
  chat_enabled:    boolean("chat_enabled").notNull().default(true),
  recording_allowed: boolean("recording_allowed").notNull().default(true),
  started_at:      timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  ended_at:        timestamp("ended_at", { withTimezone: true }),
  // Set when the host disconnects (page refresh, tab close, network drop)
  // instead of ending the session immediately — see migration 0074. Null
  // means the host is actively connected. A host reconnecting within the
  // grace period (routes/audio-circles.ts GRACE_PERIOD_MS) clears this back
  // to null; if they don't return in time, the session is lazily ended the
  // next time anyone fetches it.
  host_disconnected_at: timestamp("host_disconnected_at", { withTimezone: true }),
  created_at:      timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("audio_circle_sessions_circle_idx").on(t.circle_id),
  index("audio_circle_sessions_status_idx").on(t.status),
  index("audio_circle_sessions_host_idx").on(t.host_id),
]);

/**
 * Everyone currently (or previously) in a session, and their role. Role
 * transitions (listener -> speaker via hand-raise + host approval, speaker ->
 * listener via host demotion or self-demotion) are all just updates to this
 * row — see routes/audio-circles.ts. "Currently in the room" is computed as
 * "most recent row for this (session_id, user_id) has left_at IS NULL" —
 * same left_at-based pattern the rest of this codebase uses for milestones.
 *
 * Roles: host | co_host | speaker | listener
 * co_host can promote/demote/mute/kick/block but cannot end the session or
 * control recording — see migration 0084.
 */
export const audioCircleParticipantsTable = pgTable("audio_circle_participants", {
  id:             serial("id").primaryKey(),
  session_id:     integer("session_id").notNull().references(() => audioCircleSessionsTable.id, { onDelete: "cascade" }),
  user_id:        integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  role:           text("role").notNull().default("listener"), // host | co_host | speaker | listener
  hand_raised:    boolean("hand_raised").notNull().default(false),
  // Timestamp when the hand was raised — used to sort the queue (oldest first)
  // and display a "Xm Ys waiting" counter that survives page refreshes.
  hand_raised_at: timestamp("hand_raised_at", { withTimezone: true }),
  muted:          boolean("muted").notNull().default(false),
  joined_at:      timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  left_at:        timestamp("left_at", { withTimezone: true }),
  // Heartbeat: updated every ~30s by the client. Used to detect ghost
  // participants (crashed tab, mobile backgrounding) in a lazy sweep.
  last_seen_at:   timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("audio_circle_participants_session_idx").on(t.session_id),
  index("audio_circle_participants_user_idx").on(t.user_id),
  index("audio_circle_participants_last_seen_idx").on(t.last_seen_at),
]);

/**
 * A user's subscription to a circle channel. When a new session starts in a
 * followed circle the server sends a `circle_went_live` WS event so the user
 * can join immediately without polling. One row per (user, circle).
 */
export const audioCircleFollowsTable = pgTable("audio_circle_follows", {
  id:        serial("id").primaryKey(),
  user_id:   integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  circle_id: integer("circle_id").notNull().references(() => audioCirclesTable.id, { onDelete: "cascade" }),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("audio_circle_follows_user_circle_uidx").on(t.user_id, t.circle_id),
  index("audio_circle_follows_user_idx").on(t.user_id),
  index("audio_circle_follows_circle_idx").on(t.circle_id),
]);

/**
 * Persistent host-initiated blocks. A blocked user cannot rejoin any future
 * session hosted by the same host. Survives session end.
 */
export const circleBlocksTable = pgTable("circle_blocks", {
  id:              serial("id").primaryKey(),
  host_id:         integer("host_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  blocked_user_id: integer("blocked_user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  session_id:      integer("session_id").references(() => audioCircleSessionsTable.id, { onDelete: "set null" }),
  created_at:      timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("circle_blocks_host_blocked_uidx").on(t.host_id, t.blocked_user_id),
  index("circle_blocks_host_idx").on(t.host_id),
  index("circle_blocks_blocked_idx").on(t.blocked_user_id),
]);

/**
 * Incident reports from circle participants, logged for admin review.
 * Survives session end so reports can be investigated after the session ends.
 */
export const circleReportsTable = pgTable("circle_reports", {
  id:          serial("id").primaryKey(),
  session_id:  integer("session_id").references(() => audioCircleSessionsTable.id, { onDelete: "set null" }),
  reporter_id: integer("reporter_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  reported_id: integer("reported_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  reason:      text("reason").notNull(),
  reviewed:    boolean("reviewed").notNull().default(false),
  created_at:  timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("circle_reports_session_idx").on(t.session_id),
  index("circle_reports_reported_idx").on(t.reported_id),
  index("circle_reports_reviewed_idx").on(t.reviewed),
]);

/**
 * Persistent chat messages for a Circle session.
 *
 * Messages are written before broadcast so they survive page refreshes and
 * late-joiners can fetch the last 200 on mount. sender_id uses SET NULL so a
 * user deletion doesn't wipe the whole thread — the message text is preserved
 * with a null sender, identical to the help-request chat pattern.
 */
export const audioCircleMessagesTable = pgTable("audio_circle_messages", {
  id:         serial("id").primaryKey(),
  session_id: integer("session_id").notNull().references(() => audioCircleSessionsTable.id, { onDelete: "cascade" }),
  sender_id:  integer("sender_id").references(() => usersTable.id, { onDelete: "set null" }),
  body:       text("body").notNull(),
  moderation_status: text("moderation_status").notNull().default("approved"),
  moderation_reason: text("moderation_reason"),
  sent_at:    timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("audio_circle_messages_session_idx").on(t.session_id),
  index("audio_circle_messages_sent_at_idx").on(t.sent_at),
]);

/**
 * A session scheduled inside a circle for a future start time (§11 item
 * 2.10 — Spirals scheduling). The circle stays the permanent space; a
 * scheduled session is an announced future broadcast in it. Lifecycle:
 * scheduled -> started (slice v converts it into a live
 * audio_circle_sessions row and records started_session_id) | cancelled
 * (host, while upcoming) | expired (slice v, unstarted past its grace
 * window). Start times are stored in UTC (timestamptz); clients render
 * local time. RSVP is a notification signup only — never a standing,
 * ranking, or rewards signal.
 */
export const audioCircleScheduledSessionsTable = pgTable("audio_circle_scheduled_sessions", {
  id:              serial("id").primaryKey(),
  circle_id:       integer("circle_id").notNull().references(() => audioCirclesTable.id, { onDelete: "cascade" }),
  // Same set-null reasoning as audio_circle_sessions.host_id: deleting the
  // host's account must not wipe the announced session record.
  host_id:         integer("host_id").references(() => usersTable.id, { onDelete: "set null" }),
  title:           text("title").notNull(),
  description:     text("description"),
  topic:           text("topic"),
  // Audio/video format: false = audio only, true = video enabled — mirrors
  // audio_circle_sessions.video_enabled so Start can carry it over verbatim.
  video_enabled:   boolean("video_enabled").notNull().default(false),
  max_speakers:    integer("max_speakers").notNull().default(13),
  recording_allowed: boolean("recording_allowed").notNull().default(false),
  scheduled_start_at: timestamp("scheduled_start_at", { withTimezone: true }).notNull(),
  status:          text("status").notNull().default("scheduled"), // scheduled | started | cancelled | expired
  started_session_id: integer("started_session_id").references(() => audioCircleSessionsTable.id, { onDelete: "set null" }),
  cancelled_at:    timestamp("cancelled_at", { withTimezone: true }),
  // Slice (iv) notification delivery markers (migration 0222): set once,
  // before sending, so a reminder / went-live notice is delivered at most
  // once across restarts and instances. Never a standing signal.
  host_reminder_sent_at: timestamp("host_reminder_sent_at", { withTimezone: true }),
  live_notified_at: timestamp("live_notified_at", { withTimezone: true }),
  // Slice (v) lifecycle (migration 0223): set when an unstarted session
  // passes its start-time grace window and expires. The status transition
  // to "expired" is itself the durable claim — only the caller that wins
  // it notifies the host and releases the RSVPs.
  expired_at:      timestamp("expired_at", { withTimezone: true }),
  // Slice (vi) recurring series (migration 0224): rows created as one
  // weekly series share a series_id (UUID minted at creation) and carry
  // a 1-based series_index. Each occurrence is still its own scheduled
  // session for RSVP/notification/lifecycle; the series columns are a
  // grouping record only. Non-series sessions keep both NULL.
  series_id:       text("series_id"),
  series_index:    integer("series_index"),
  created_at:      timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at:      timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("audio_circle_scheduled_sessions_circle_idx").on(t.circle_id),
  index("audio_circle_scheduled_sessions_host_idx").on(t.host_id),
  index("audio_circle_scheduled_sessions_status_start_idx").on(t.status, t.scheduled_start_at),
  index("audio_circle_scheduled_sessions_series_idx").on(t.series_id),
]);

/**
 * One user's RSVP ("notify me") to a scheduled session. One row per
 * (scheduled session, user); removing the row is un-RSVP. Notification
 * delivery rides slice (iv); this table is the signup record only.
 */
export const audioCircleScheduledRsvpsTable = pgTable("audio_circle_scheduled_rsvps", {
  id:                   serial("id").primaryKey(),
  scheduled_session_id: integer("scheduled_session_id").notNull().references(() => audioCircleScheduledSessionsTable.id, { onDelete: "cascade" }),
  user_id:              integer("user_id").notNull().references(() => usersTable.id, { onDelete: "cascade" }),
  created_at:           timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex("audio_circle_scheduled_rsvps_session_user_uidx").on(t.scheduled_session_id, t.user_id),
  index("audio_circle_scheduled_rsvps_user_idx").on(t.user_id),
  index("audio_circle_scheduled_rsvps_session_idx").on(t.scheduled_session_id),
]);

export type AudioCircleMessage = typeof audioCircleMessagesTable.$inferSelect;
export type InsertAudioCircleMessage = typeof audioCircleMessagesTable.$inferInsert;

export type AudioCircle = typeof audioCirclesTable.$inferSelect;
export type InsertAudioCircle = typeof audioCirclesTable.$inferInsert;
export type AudioCircleSession = typeof audioCircleSessionsTable.$inferSelect;
export type InsertAudioCircleSession = typeof audioCircleSessionsTable.$inferInsert;
export type AudioCircleParticipant = typeof audioCircleParticipantsTable.$inferSelect;
export type InsertAudioCircleParticipant = typeof audioCircleParticipantsTable.$inferInsert;
export type AudioCircleFollow = typeof audioCircleFollowsTable.$inferSelect;
export type InsertAudioCircleFollow = typeof audioCircleFollowsTable.$inferInsert;
export type CircleBlock = typeof circleBlocksTable.$inferSelect;
export type InsertCircleBlock = typeof circleBlocksTable.$inferInsert;
export type CircleReport = typeof circleReportsTable.$inferSelect;
export type InsertCircleReport = typeof circleReportsTable.$inferInsert;
export type AudioCircleScheduledSession = typeof audioCircleScheduledSessionsTable.$inferSelect;
export type InsertAudioCircleScheduledSession = typeof audioCircleScheduledSessionsTable.$inferInsert;
export type AudioCircleScheduledRsvp = typeof audioCircleScheduledRsvpsTable.$inferSelect;
export type InsertAudioCircleScheduledRsvp = typeof audioCircleScheduledRsvpsTable.$inferInsert;
