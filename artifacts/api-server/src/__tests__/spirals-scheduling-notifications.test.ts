import { readFileSync } from "node:fs";

const lib = readFileSync(new URL("../lib/spiral-scheduled-notifications.ts", import.meta.url), "utf8");
const worker = readFileSync(new URL("../workers/spiral-scheduled-notifications-worker.ts", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
const schema = readFileSync(new URL("../../../../lib/db/src/schema/audio-circles.ts", import.meta.url), "utf8");
const migration = readFileSync(new URL("../../../../lib/db/migrations/0222_spiral_scheduled_notification_markers.sql", import.meta.url), "utf8");

// §11 item (2.10) Spirals scheduling, slice (iv) — notifications. RSVP'd
// users and space followers are notified when a scheduled session goes
// live (the same went-live nudge path the live start handler uses), and
// the host gets a reminder shortly before start. Delivery is claimed
// durably first so nothing double-sends; a notification signup is never
// a standing or rewards signal.
describe("spirals scheduling notifications (§11 item 2.10iv)", () => {
  it("migration 0222 + schema carry both durable delivery markers", () => {
    expect(migration).toContain('"host_reminder_sent_at" timestamp with time zone');
    expect(migration).toContain('"live_notified_at" timestamp with time zone');
    expect(schema).toContain('host_reminder_sent_at: timestamp("host_reminder_sent_at"');
    expect(schema).toContain('live_notified_at: timestamp("live_notified_at"');
  });

  it("the host reminder targets sessions starting within the reminder window, unreminded only", () => {
    expect(lib).toContain("SPIRAL_HOST_REMINDER_WINDOW_MS = 15 * 60 * 1000");
    expect(lib).toContain("isNull(audioCircleScheduledSessionsTable.host_reminder_sent_at)");
    expect(lib).toContain('title: "Your Spiral starts soon"');
    expect(lib).toContain("row.host_id");
  });

  it("delivery is claimed durably before sending, for both kinds", () => {
    expect(lib).toContain("claimHostReminder");
    expect(lib).toContain("claimLiveNotification");
    expect(lib).toContain("isNull(audioCircleScheduledSessionsTable.live_notified_at)");
    // The went-live entry point refuses rows that are not started yet —
    // the start transition itself is slice (v); this slice delivers for it.
    expect(lib).toContain('row.status !== "started"');
    expect(lib).toContain("row.started_session_id == null");
  });

  it("went-live recipients are RSVPs union space followers, minus host and blocked pairs", () => {
    expect(lib).toContain("audioCircleScheduledRsvpsTable");
    expect(lib).toContain("audioCircleFollowsTable");
    expect(lib).toContain("blockedUserIdsAgainst(recipientIds, [hostId])");
    expect(lib).toContain(".filter((id) => id !== hostId)");
  });

  it("went-live reuses the live start handler's nudge path and adds a closed-app push", () => {
    expect(lib).toContain('type: "circle_went_live"');
    expect(lib).toContain("sendToUser");
    expect(lib).toContain("sendPushToUser");
    expect(lib).toContain('notifType: "community"');
  });

  it("the sweep worker is registered and started like the other interval workers", () => {
    expect(worker).toContain("processSpiralScheduledNotifications");
    expect(worker).toContain("FIVE_MINUTES_MS");
    expect(index).toContain('registerWorker("spiral-scheduled-notifications"');
    expect(index).toContain("startSpiralScheduledNotificationsWorker()");
  });

  it("no rewards or standing machinery rides the notifications", () => {
    expect(lib).not.toContain("trust_score");
    expect(lib).not.toContain("benevolence");
    expect(lib.toLowerCase()).not.toContain("leaderboard");
  });
});
