import { readFileSync } from "node:fs";

const audioCirclesRoute = readFileSync(new URL("../routes/audio-circles.ts", import.meta.url), "utf8");
const cancellationLib = readFileSync(new URL("../lib/spiral-scheduled-cancellation.ts", import.meta.url), "utf8");
const schema = readFileSync(new URL("../../../../lib/db/src/schema/audio-circles.ts", import.meta.url), "utf8");
const migration = readFileSync(new URL("../../../../lib/db/migrations/0221_spiral_scheduled_sessions.sql", import.meta.url), "utf8");

// §11 item (2.10) Spirals scheduling, slice (i) — data + API. A scheduled
// session belongs to a Spiral space, is created by any approved user (the
// same gate as hosting live), carries title/description/topic, audio/video
// format, speaker limit, recording-allowed toggle, and a UTC start time;
// the host can edit or cancel while upcoming; RSVP is a per-user
// notification signup only — never a standing or rewards signal.
describe("spirals scheduling data + API (§11 item 2.10i)", () => {
  it("the schema carries the scheduled-session and RSVP tables", () => {
    expect(schema).toContain('pgTable("audio_circle_scheduled_sessions"');
    expect(schema).toContain('pgTable("audio_circle_scheduled_rsvps"');
    expect(schema).toContain("scheduled_start_at");
    expect(schema).toContain("started_session_id");
    expect(schema).toContain("audio_circle_scheduled_rsvps_session_user_uidx");
  });

  it("migration 0221 creates both tables with the same shapes", () => {
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS "audio_circle_scheduled_sessions"');
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS "audio_circle_scheduled_rsvps"');
    expect(migration).toContain('"scheduled_start_at" timestamp with time zone NOT NULL');
    expect(migration).toContain('REFERENCES "audio_circles"("id") ON DELETE cascade');
  });

  it("creation sits behind the same approved gate as hosting live", () => {
    expect(audioCirclesRoute).toContain('"/audio-circles/:id/schedule", requireAuth, requireApproved');
    expect(audioCirclesRoute).toContain('"/audio-circles/:id/start", requireAuth, requireApproved');
  });

  it("creation validates a future start time within a bounded horizon", () => {
    expect(audioCirclesRoute).toContain("scheduled_start_at must be in the future");
    expect(audioCirclesRoute).toContain("MAX_SCHEDULE_HORIZON_MS");
    expect(audioCirclesRoute).toContain("VALID_SPEAKER_LIMITS");
  });

  it("the cross-space upcoming list is registered before /audio-circles/:id", () => {
    const listIdx = audioCirclesRoute.indexOf('"/audio-circles/scheduled-sessions"');
    const detailIdx = audioCirclesRoute.indexOf('"/audio-circles/:id", requireAuth');
    expect(listIdx).toBeGreaterThan(-1);
    expect(detailIdx).toBeGreaterThan(listIdx);
  });

  it("only the host can edit or cancel, and only while upcoming", () => {
    expect(audioCirclesRoute).toContain("Only the host can edit this scheduled Spiral");
    expect(audioCirclesRoute).toContain("Only the host can cancel this scheduled Spiral");
    // Slice (vi) moved the cancelled transition into the shared
    // cancellation helper (CAS + RSVP notice); the route delegates.
    expect(cancellationLib).toContain('status: "cancelled"');
    expect(audioCirclesRoute).toContain("cancelSpiralScheduledSession(row)");
    expect(audioCirclesRoute).toContain("isUpcomingScheduled");
  });

  it("RSVP is idempotent, host-exempt, and removable", () => {
    expect(audioCirclesRoute).toContain('"/audio-circle-scheduled-sessions/:id/rsvp", requireAuth, requireApproved');
    expect(audioCirclesRoute).toContain('"/audio-circle-scheduled-sessions/:id/unrsvp", requireAuth,');
    expect(audioCirclesRoute).toContain("onConflictDoNothing");
    expect(audioCirclesRoute).toContain("does not need to RSVP");
  });

  it("no rewards or standing machinery rides the scheduling surface", () => {
    const section = audioCirclesRoute.slice(
      audioCirclesRoute.indexOf("Scheduled sessions (§11 item 2.10"),
      audioCirclesRoute.indexOf("// GET /audio-circles/:id — one circle"),
    );
    expect(section).not.toContain("trust_score");
    expect(section).not.toContain("benevolence");
    expect(section.toLowerCase()).not.toContain("leaderboard");
  });
});
