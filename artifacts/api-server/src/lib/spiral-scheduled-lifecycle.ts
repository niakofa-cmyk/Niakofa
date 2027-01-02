/**
 * §11 item (2.10) Spirals scheduling, slice (v) — lifecycle expiry.
 *
 * A scheduled session that is never started does not linger as if it
 * might still happen: once its scheduled start is more than
 * SPIRAL_SCHEDULED_EXPIRY_GRACE_MS in the past, it expires honestly —
 *
 *  - status flips "scheduled" -> "expired" with expired_at set. That
 *    compare-and-swap IS the durable claim: only the caller that wins
 *    the transition notifies anyone, so restarts and multiple instances
 *    cannot double-send or double-release.
 *  - the host gets one push saying the session did not start and has
 *    expired;
 *  - the RSVPs are released (rows deleted — they were a notification
 *    signup for a session that will not happen, never a standing,
 *    ranking, or rewards signal).
 *
 * Starting is handled by the route (POST
 * /audio-circle-scheduled-sessions/:id/start), which enforces the same
 * windows from the constants below: a host may start from
 * SPIRAL_SCHEDULED_START_EARLY_MS before the scheduled time until the
 * grace window closes.
 */
import {
  db,
  audioCirclesTable,
  audioCircleScheduledSessionsTable,
  audioCircleScheduledRsvpsTable,
} from "@workspace/db";
import { and, eq, lte } from "drizzle-orm";
import { sendPushToUser } from "../routes/push";
import { logger } from "./logger";

/** A host may start a scheduled Spiral this long before its start time. */
export const SPIRAL_SCHEDULED_START_EARLY_MS = 15 * 60 * 1000;
/** An unstarted session expires this long after its scheduled start. */
export const SPIRAL_SCHEDULED_EXPIRY_GRACE_MS = 60 * 60 * 1000;

type ScheduledRow = typeof audioCircleScheduledSessionsTable.$inferSelect;

function pastGrace(row: ScheduledRow, now: Date): boolean {
  return row.scheduled_start_at.getTime() + SPIRAL_SCHEDULED_EXPIRY_GRACE_MS <= now.getTime();
}

/**
 * Expire one scheduled session if it is still "scheduled" and past its
 * grace window. Returns true only for the caller that won the status
 * transition (and therefore sent the host notice + released RSVPs).
 */
export async function expireSpiralScheduledSession(
  row: ScheduledRow,
  now: Date = new Date(),
): Promise<boolean> {
  if (row.status !== "scheduled" || !pastGrace(row, now)) return false;

  const [claimed] = await db
    .update(audioCircleScheduledSessionsTable)
    .set({ status: "expired", expired_at: now, updated_at: now })
    .where(and(
      eq(audioCircleScheduledSessionsTable.id, row.id),
      eq(audioCircleScheduledSessionsTable.status, "scheduled"),
    ))
    .returning({ id: audioCircleScheduledSessionsTable.id });
  if (!claimed) return false;

  // RSVPs released: the signup was for a session that will not happen.
  await db
    .delete(audioCircleScheduledRsvpsTable)
    .where(eq(audioCircleScheduledRsvpsTable.scheduled_session_id, row.id));

  if (row.host_id != null) {
    const [circle] = await db
      .select({ name: audioCirclesTable.name })
      .from(audioCirclesTable)
      .where(eq(audioCirclesTable.id, row.circle_id))
      .limit(1);
    await sendPushToUser(row.host_id, {
      title: "Your scheduled Spiral expired",
      body: `"${row.title}"${circle ? ` in ${circle.name}` : ""} was not started, so it has expired. You can schedule it again any time.`,
      notifType: "community",
      url: "/audio-spirals",
    }).catch((err) => logger.warn({ err, scheduled_session_id: row.id }, "spiral-scheduled: expiry host push failed"));
  }
  return true;
}

/** Expire one session by id (used by the start route's too-late path). */
export async function expireSpiralScheduledSessionById(
  id: number,
  now: Date = new Date(),
): Promise<boolean> {
  const [row] = await db
    .select()
    .from(audioCircleScheduledSessionsTable)
    .where(eq(audioCircleScheduledSessionsTable.id, id))
    .limit(1);
  if (!row) return false;
  return expireSpiralScheduledSession(row, now);
}

/**
 * One sweep: expire every still-scheduled session past its grace window.
 * Returns how many sessions this caller expired. Runs inside the
 * spiral-scheduled-notifications worker's 5-minute sweep.
 */
export async function processSpiralScheduledExpiries(
  now: Date = new Date(),
): Promise<{ expired: number }> {
  const cutoff = new Date(now.getTime() - SPIRAL_SCHEDULED_EXPIRY_GRACE_MS);
  const due = await db
    .select()
    .from(audioCircleScheduledSessionsTable)
    .where(and(
      eq(audioCircleScheduledSessionsTable.status, "scheduled"),
      lte(audioCircleScheduledSessionsTable.scheduled_start_at, cutoff),
    ))
    .limit(100);

  let expired = 0;
  for (const row of due) {
    if (await expireSpiralScheduledSession(row, now)) expired++;
  }
  return { expired };
}
