/**
 * §11 item (2.10) Spirals scheduling, slice (iv) — notifications.
 *
 * Two deliveries, both plain notification signups — never a standing,
 * ranking, or rewards signal:
 *
 *  1. Host reminder: shortly before a scheduled session starts
 *     (REMINDER_WINDOW_MS), the host gets one push. Delivery is claimed
 *     durably first (host_reminder_sent_at, migration 0222) so restarts
 *     and multiple instances cannot double-send.
 *  2. Went-live: when a scheduled session is started (slice (v) records
 *     status="started" + started_session_id on the row), everyone who
 *     RSVP'd ("notify me") plus everyone following the space is notified
 *     through the SAME went-live nudge path the live start handler uses —
 *     the `circle_went_live` WebSocket event — plus a push for members
 *     whose app is closed. Recipients exclude the host and anyone with a
 *     block either way against the host, matching live discovery.
 *     Delivery is claimed durably first (live_notified_at).
 *
 * Slice (v) may also call notifyScheduledSpiralWentLive directly at start
 * time for immediacy; the worker sweep below is the backstop that makes
 * delivery happen even if that call is missed.
 */
import {
  db,
  audioCirclesTable,
  audioCircleSessionsTable,
  audioCircleFollowsTable,
  audioCircleScheduledSessionsTable,
  audioCircleScheduledRsvpsTable,
  usersTable,
} from "@workspace/db";
import { and, eq, gt, isNotNull, isNull, lte } from "drizzle-orm";
import { blockedUserIdsAgainst } from "./user-blocks";
import { sendToUser } from "./ws-hub";
import { sendPushToUser } from "../routes/push";
import { logger } from "./logger";

export const SPIRAL_HOST_REMINDER_WINDOW_MS = 15 * 60 * 1000;

type ScheduledRow = typeof audioCircleScheduledSessionsTable.$inferSelect;

/** Claim the host-reminder slot; returns true only for the claiming caller. */
async function claimHostReminder(id: number, now: Date): Promise<boolean> {
  const claimed = await db
    .update(audioCircleScheduledSessionsTable)
    .set({ host_reminder_sent_at: now, updated_at: now })
    .where(and(
      eq(audioCircleScheduledSessionsTable.id, id),
      isNull(audioCircleScheduledSessionsTable.host_reminder_sent_at),
    ))
    .returning({ id: audioCircleScheduledSessionsTable.id });
  return claimed.length > 0;
}

/** Claim the went-live slot; returns true only for the claiming caller. */
async function claimLiveNotification(id: number, now: Date): Promise<boolean> {
  const claimed = await db
    .update(audioCircleScheduledSessionsTable)
    .set({ live_notified_at: now, updated_at: now })
    .where(and(
      eq(audioCircleScheduledSessionsTable.id, id),
      isNull(audioCircleScheduledSessionsTable.live_notified_at),
    ))
    .returning({ id: audioCircleScheduledSessionsTable.id });
  return claimed.length > 0;
}

async function sendHostReminder(row: ScheduledRow): Promise<boolean> {
  if (row.host_id == null) return false;
  if (!(await claimHostReminder(row.id, new Date()))) return false;
  const [circle] = await db
    .select({ name: audioCirclesTable.name })
    .from(audioCirclesTable)
    .where(eq(audioCirclesTable.id, row.circle_id))
    .limit(1);
  await sendPushToUser(row.host_id, {
    title: "Your Spiral starts soon",
    body: `"${row.title}"${circle ? ` in ${circle.name}` : ""} is scheduled to start shortly. Open Niakofa when you're ready to go live.`,
    notifType: "community",
    url: "/audio-spirals",
  }).catch((err) => logger.warn({ err, scheduled_session_id: row.id }, "spiral-scheduled: host reminder push failed"));
  return true;
}

/**
 * Notify RSVP'd users + space followers that a scheduled session went
 * live. No-ops unless the row is started with a live session recorded and
 * the notification has not already been claimed. Returns recipients sent.
 */
export async function notifyScheduledSpiralWentLive(scheduledSessionId: number): Promise<number> {
  const [row] = await db
    .select()
    .from(audioCircleScheduledSessionsTable)
    .where(eq(audioCircleScheduledSessionsTable.id, scheduledSessionId))
    .limit(1);
  if (!row || row.status !== "started" || row.started_session_id == null || row.live_notified_at != null) {
    return 0;
  }
  if (!(await claimLiveNotification(row.id, new Date()))) return 0;

  const [session] = await db
    .select()
    .from(audioCircleSessionsTable)
    .where(eq(audioCircleSessionsTable.id, row.started_session_id))
    .limit(1);
  const [circle] = await db
    .select({ name: audioCirclesTable.name })
    .from(audioCirclesTable)
    .where(eq(audioCirclesTable.id, row.circle_id))
    .limit(1);
  if (!session || !circle) return 0;

  const hostId = row.host_id ?? session.host_id;
  const [host] = hostId == null
    ? []
    : await db.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, hostId)).limit(1);

  const rsvps = await db
    .select({ user_id: audioCircleScheduledRsvpsTable.user_id })
    .from(audioCircleScheduledRsvpsTable)
    .where(eq(audioCircleScheduledRsvpsTable.scheduled_session_id, row.id));
  const followers = await db
    .select({ user_id: audioCircleFollowsTable.user_id })
    .from(audioCircleFollowsTable)
    .where(eq(audioCircleFollowsTable.circle_id, row.circle_id));

  const recipientIds = [...new Set([...rsvps, ...followers].map((r) => r.user_id))]
    .filter((id) => id !== hostId);
  const blockedIds = hostId == null
    ? new Set<number>()
    : await blockedUserIdsAgainst(recipientIds, [hostId]);

  let sent = 0;
  for (const userId of recipientIds) {
    if (blockedIds.has(userId)) continue;
    // Same went-live nudge the live start handler sends its followers.
    void sendToUser(userId, {
      type: "circle_went_live",
      payload: {
        session_id: session.id,
        circle_id: row.circle_id,
        circle_name: circle.name,
        title: session.title,
        host_id: hostId ?? 0,
        host_name: host?.name ?? "Someone",
        video_enabled: session.video_enabled,
      },
    }).catch((err) => logger.warn({ err, scheduled_session_id: row.id }, "spiral-scheduled: went-live WS nudge failed"));
    await sendPushToUser(userId, {
      title: `${circle.name} is live`,
      body: `"${session.title}" hosted by ${host?.name ?? "Someone"} has started.`,
      notifType: "community",
      url: "/audio-spirals",
    }).catch((err) => logger.warn({ err, scheduled_session_id: row.id }, "spiral-scheduled: went-live push failed"));
    sent++;
  }
  return sent;
}

/**
 * One sweep: host reminders for sessions starting within the reminder
 * window, plus went-live delivery for any started session not yet
 * notified. Returns per-kind counts for the worker log / registry.
 */
export async function processSpiralScheduledNotifications(
  now: Date = new Date(),
): Promise<{ reminders: number; wentLive: number }> {
  const windowEnd = new Date(now.getTime() + SPIRAL_HOST_REMINDER_WINDOW_MS);
  const due = await db
    .select()
    .from(audioCircleScheduledSessionsTable)
    .where(and(
      eq(audioCircleScheduledSessionsTable.status, "scheduled"),
      isNotNull(audioCircleScheduledSessionsTable.host_id),
      isNull(audioCircleScheduledSessionsTable.host_reminder_sent_at),
      gt(audioCircleScheduledSessionsTable.scheduled_start_at, now),
      lte(audioCircleScheduledSessionsTable.scheduled_start_at, windowEnd),
    ))
    .limit(100);

  let reminders = 0;
  for (const row of due) {
    if (await sendHostReminder(row)) reminders++;
  }

  const started = await db
    .select({ id: audioCircleScheduledSessionsTable.id })
    .from(audioCircleScheduledSessionsTable)
    .where(and(
      eq(audioCircleScheduledSessionsTable.status, "started"),
      isNotNull(audioCircleScheduledSessionsTable.started_session_id),
      isNull(audioCircleScheduledSessionsTable.live_notified_at),
    ))
    .limit(100);

  let wentLive = 0;
  for (const row of started) {
    wentLive += await notifyScheduledSpiralWentLive(row.id);
  }

  return { reminders, wentLive };
}
