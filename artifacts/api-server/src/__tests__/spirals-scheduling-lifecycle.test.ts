import { readFileSync } from "node:fs";

const routes = readFileSync(new URL("../routes/audio-circles.ts", import.meta.url), "utf8");
const lifecycle = readFileSync(new URL("../lib/spiral-scheduled-lifecycle.ts", import.meta.url), "utf8");
const worker = readFileSync(new URL("../workers/spiral-scheduled-notifications-worker.ts", import.meta.url), "utf8");
const schema = readFileSync(new URL("../../../../lib/db/src/schema/audio-circles.ts", import.meta.url), "utf8");
const migration = readFileSync(new URL("../../../../lib/db/migrations/0223_spiral_scheduled_expiry.sql", import.meta.url), "utf8");

// §11 item (2.10) Spirals scheduling, slice (v) — lifecycle. Start
// converts a scheduled session into the live session in the same space
// and fires the slice-(iv) went-live notification; an unstarted session
// expires after its grace window (expired shown honestly, host
// notified, RSVPs released). No standing / rewards signal anywhere.
describe("spirals scheduling lifecycle (§11 item 2.10v)", () => {
  it("migration 0223 + schema carry the expiry marker", () => {
    expect(migration).toContain('"expired_at" timestamp with time zone');
    expect(schema).toContain('expired_at:      timestamp("expired_at"');
  });

  it("the start route is host-only and converts the scheduled row's own fields", () => {
    expect(routes).toContain('router.post("/audio-circle-scheduled-sessions/:id/start"');
    expect(routes).toContain("Only the host can start this scheduled Spiral");
    expect(routes).toContain("title: row.title");
    expect(routes).toContain("video_enabled: row.video_enabled");
    expect(routes).toContain("max_speakers: row.max_speakers");
    expect(routes).toContain("recording_allowed: row.recording_allowed");
    expect(routes).toContain('role: "host"');
  });

  it("the scheduled -> started transition is a compare-and-swap that records the live session", () => {
    expect(routes).toContain('status: "started", started_session_id: session.id');
    expect(routes).toContain('eq(audioCircleScheduledSessionsTable.status, "scheduled")');
    // A lost race removes the just-created live session — no duplicate room.
    expect(routes).toContain("removeCircleParticipant(session.id, hostId)");
    expect(routes).toContain("This scheduled Spiral has already started");
  });

  it("a space that already has a live session refuses with that session's id", () => {
    expect(routes).toContain("This circle already has a live session — join it instead");
  });

  it("start enforces the early window and the expiry grace window", () => {
    expect(routes).toContain("SPIRAL_SCHEDULED_START_EARLY_MS");
    expect(routes).toContain("SPIRAL_SCHEDULED_EXPIRY_GRACE_MS");
    expect(routes).toContain("expireSpiralScheduledSessionById(id)");
    expect(lifecycle).toContain("SPIRAL_SCHEDULED_START_EARLY_MS = 15 * 60 * 1000");
    expect(lifecycle).toContain("SPIRAL_SCHEDULED_EXPIRY_GRACE_MS = 60 * 60 * 1000");
  });

  it("starting fires the slice-(iv) went-live notification path", () => {
    expect(routes).toContain("notifyScheduledSpiralWentLive(id)");
    expect(routes).toContain('from "../lib/spiral-scheduled-notifications"');
  });

  it("expiry claims the status transition before notifying or releasing", () => {
    expect(lifecycle).toContain('status: "expired", expired_at: now');
    expect(lifecycle).toContain('eq(audioCircleScheduledSessionsTable.status, "scheduled")');
    expect(lifecycle).toContain("if (!claimed) return false");
  });

  it("expiry notifies the host and releases the RSVPs", () => {
    expect(lifecycle).toContain('title: "Your scheduled Spiral expired"');
    expect(lifecycle).toContain("sendPushToUser(row.host_id");
    expect(lifecycle).toContain("delete(audioCircleScheduledRsvpsTable)");
  });

  it("the 5-minute worker sweep also runs expiries", () => {
    expect(worker).toContain("processSpiralScheduledExpiries");
    expect(worker).toContain("processSpiralScheduledNotifications");
  });

  it("the host's own sessions are listed in every status for honest display", () => {
    expect(routes).toContain('router.get("/audio-circles/my-scheduled-sessions"');
    expect(routes).toContain("eq(audioCircleScheduledSessionsTable.host_id, viewerId)");
    // Registered before the /audio-circles/:id capture.
    expect(routes.indexOf('"/audio-circles/my-scheduled-sessions"')).toBeLessThan(
      routes.indexOf('router.get("/audio-circles/:id"'),
    );
  });

  it("no rewards or standing machinery rides the lifecycle", () => {
    expect(lifecycle).not.toContain("trust_score");
    expect(lifecycle).not.toContain("benevolence");
    expect(lifecycle.toLowerCase()).not.toContain("leaderboard");
  });
});
