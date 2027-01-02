import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// §11 item (2.10)(v): lifecycle UI. The host's My Scheduled Spirals list
// loads their own sessions in every status from
// my-scheduled-sessions: a startable session (from 15 minutes before its
// time until the 60-minute grace window closes) offers Start now, which
// converts it into the live room; started sessions offer Join; expired
// and cancelled sessions are shown honestly with no actions. RSVP stays
// a notification signup — its count is never rendered.
const page = readFileSync(
  new URL("../../pages/audio-circles.tsx", import.meta.url),
  "utf8",
);

describe("spirals scheduling lifecycle UI (§11 item 2.10v)", () => {
  it("the host list loads every status from the mine endpoint", () => {
    expect(page).toContain("/api/audio-circles/my-scheduled-sessions`");
    expect(page).toContain("setMyScheduled((data.scheduled_sessions ?? []) as ScheduledSession[])");
  });

  it("start posts to the slice-(v) start endpoint and enters the live room", () => {
    expect(page).toContain("/api/audio-circle-scheduled-sessions/${session.id}/start`");
    expect(page).toContain("setLocation(SPIRALS_PATHS.room(data.session.id))");
    // A 409 carrying a session id (already live) also enters that room.
    expect(page).toContain("setLocation(SPIRALS_PATHS.room(data.session_id))");
  });

  it("the Start button renders only inside the start window", () => {
    expect(page).toContain("isStartableScheduled(session)");
    expect(page).toContain("SCHEDULED_START_EARLY_MS = 15 * 60 * 1000");
    expect(page).toContain("SCHEDULED_EXPIRY_GRACE_MS = 60 * 60 * 1000");
    expect(page).toContain("Start now");
  });

  it("started sessions offer Join and expired / cancelled are labelled honestly", () => {
    expect(page).toContain("Join live Spiral");
    expect(page).toContain('session.status === "started"');
    expect(page).toContain("Expired — this session was not started");
    expect(page).toContain('session.status === "expired"');
    expect(page).toContain('session.status === "cancelled"');
  });

  it("edit and cancel actions render only for still-scheduled sessions", () => {
    expect(page).toContain('session.status === "scheduled" && (');
  });

  it("RSVP counts are never rendered as a score or standing signal", () => {
    expect(page).not.toContain("rsvp_count");
  });
});
