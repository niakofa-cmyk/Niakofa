/**
 * §11 item (2.10) Spirals scheduling, slice (vi) — cancellation notices.
 *
 * Cancelling a scheduled session (a single occurrence, or every future
 * occurrence when a host ends a series) is honest to the people who
 * signed up for it:
 *
 *  - the status flip "scheduled" -> "cancelled" is a compare-and-swap —
 *    only the caller that wins the transition notifies anyone, so
 *    restarts and multiple instances cannot double-send;
 *  - every RSVP'd user (except the host) gets one push saying the
 *    session will not happen;
 *  - the RSVPs are then released (rows deleted — the signup was for a
 *    session that will not happen, never a standing signal).
 */
import {
  db,
  audioCirclesTable,
  audioCircleScheduledSessionsTable,
  audioCircleScheduledRsvpsTable,
} from "@workspace/db";
import { and, asc, eq } from "drizzle-orm";
import { sendPushToUser } from "../routes/push";
import { logger } from "./logger";

type ScheduledRow = typeof audioCircleScheduledSessionsTable.$inferSelect;

/**
 * Cancel one scheduled session if it is still "scheduled". Returns the
 * updated row only for the caller that won the status transition (and
 * therefore sent the RSVP notices + released the RSVPs); null otherwise.
 */
export async function cancelSpiralScheduledSession(
  row: ScheduledRow,
  now: Date = new Date(),
): Promise<ScheduledRow | null> {
  if (row.status !== "scheduled") return null;

  const [claimed] = await db
    .update(audioCircleScheduledSessionsTable)
    .set({ status: "cancelled", cancelled_at: now, updated_at: now })
    .where(and(
      eq(audioCircleScheduledSessionsTable.id, row.id),
      eq(audioCircleScheduledSessionsTable.status, "scheduled"),
    ))
    .returning();
  if (!claimed) return null;

  const rsvps = await db
    .select({ user_id: audioCircleScheduledRsvpsTable.user_id })
    .from(audioCircleScheduledRsvpsTable)
    .where(eq(audioCircleScheduledRsvpsTable.scheduled_session_id, row.id));

  // RSVPs released: the signup was for a session that will not happen.
  await db
    .delete(audioCircleScheduledRsvpsTable)
    .where(eq(audioCircleScheduledRsvpsTable.scheduled_session_id, row.id));

  if (rsvps.length) {
    const [circle] = await db
      .select({ name: audioCirclesTable.name })
      .from(audioCirclesTable)
      .where(eq(audioCirclesTable.id, row.circle_id))
      .limit(1);
    for (const rsvp of rsvps) {
      if (rsvp.user_id === row.host_id) continue;
      await sendPushToUser(rsvp.user_id, {
        title: "A scheduled Spiral was cancelled",
        body: `"${row.title}"${circle ? ` in ${circle.name}` : ""} will not happen as scheduled. We'll let you know if the host schedules it again.`,
        notifType: "community",
        url: "/audio-spirals",
      }).catch((err) => logger.warn({ err, scheduled_session_id: row.id }, "spiral-scheduled: cancellation push failed"));
    }
  }
  return claimed;
}

/**
 * End a weekly series: cancel every still-upcoming occurrence in it
 * (future occurrences cancelled honestly, RSVPs notified per occurrence
 * through cancelSpiralScheduledSession). Occurrences that already
 * started, expired, or were cancelled are untouched. Returns the rows
 * this caller actually cancelled.
 */
export async function endSpiralScheduledSeries(
  seriesId: string,
  now: Date = new Date(),
): Promise<ScheduledRow[]> {
  const future = await db
    .select()
    .from(audioCircleScheduledSessionsTable)
    .where(and(
      eq(audioCircleScheduledSessionsTable.series_id, seriesId),
      eq(audioCircleScheduledSessionsTable.status, "scheduled"),
    ))
    .orderBy(asc(audioCircleScheduledSessionsTable.scheduled_start_at));
  const cancelled: ScheduledRow[] = [];
  for (const row of future) {
    if (row.scheduled_start_at.getTime() <= now.getTime()) continue;
    const updated = await cancelSpiralScheduledSession(row, now);
    if (updated) cancelled.push(updated);
  }
  return cancelled;
}
