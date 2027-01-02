/**
 * §11 item (2.10) Spirals scheduling, slices (iv) + (v) — notifications
 * and lifecycle worker. Sweeps every 5 minutes: host reminders for
 * sessions starting within 15 minutes, went-live delivery for started
 * sessions not yet notified, and expiry for unstarted sessions past
 * their grace window. All delivery / transitions are claimed durably
 * in the libs, so this worker is safe to run in every instance and
 * across restarts.
 */
import { processSpiralScheduledNotifications } from "../lib/spiral-scheduled-notifications";
import { processSpiralScheduledExpiries } from "../lib/spiral-scheduled-lifecycle";
import { logger } from "../lib/logger";

const FIVE_MINUTES_MS = 5 * 60 * 1000;

async function runSweep(kind: "startup" | "scheduled"): Promise<void> {
  try {
    const { reminders, wentLive } = await processSpiralScheduledNotifications();
    const { expired } = await processSpiralScheduledExpiries();
    if (reminders > 0 || wentLive > 0 || expired > 0) {
      logger.info({ reminders, wentLive, expired }, "spiral-scheduled-notifications: sweep delivered notifications / expiries");
    }
    const { workerRan } = await import("../lib/worker-registry.js");
    workerRan("spiral-scheduled-notifications", true);
  } catch (err) {
    logger.error({ err, kind }, "spiral-scheduled-notifications: sweep failed");
    import("../lib/worker-registry.js")
      .then((m) => m.workerRan("spiral-scheduled-notifications", false))
      .catch((registryErr) => logger.warn({ err: registryErr }, "spiral-scheduled-notifications: registry report failed"));
  }
}

export function startSpiralScheduledNotificationsWorker(): () => void {
  const startupDelay = setTimeout(() => void runSweep("startup"), 2 * 60 * 1000);
  const interval = setInterval(() => void runSweep("scheduled"), FIVE_MINUTES_MS);
  logger.info({ intervalMs: FIVE_MINUTES_MS }, "spiral-scheduled-notifications: worker started");
  return () => {
    clearTimeout(startupDelay);
    clearInterval(interval);
    logger.info("spiral-scheduled-notifications: worker stopped");
  };
}
