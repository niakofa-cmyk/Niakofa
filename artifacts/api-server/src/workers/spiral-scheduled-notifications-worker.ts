/**
 * §11 item (2.10) Spirals scheduling, slice (iv) — notifications worker.
 * Sweeps every 5 minutes: host reminders for sessions starting within
 * 15 minutes, and went-live delivery for started sessions not yet
 * notified. All delivery is claimed durably in the lib, so this worker
 * is safe to run in every instance and across restarts.
 */
import { processSpiralScheduledNotifications } from "../lib/spiral-scheduled-notifications";
import { logger } from "../lib/logger";

const FIVE_MINUTES_MS = 5 * 60 * 1000;

async function runSweep(kind: "startup" | "scheduled"): Promise<void> {
  try {
    const { reminders, wentLive } = await processSpiralScheduledNotifications();
    if (reminders > 0 || wentLive > 0) {
      logger.info({ reminders, wentLive }, "spiral-scheduled-notifications: sweep delivered notifications");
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
