import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// §11 item (2.10)(ii): the Host a Spiral flow gains Start now / Schedule for
// later on top of the slice-(i) scheduling API, and the host manages their
// upcoming scheduled sessions (edit / cancel) from the discovery page.
// Starting a scheduled session (converting it into the live room) landed
// in slice (v) — the host's list now loads from my-scheduled-sessions in
// every status; the lifecycle UI is pinned by the slice-(v) test.
// RSVP stays a notification signup: its count is never rendered as a score.
const page = readFileSync(
  new URL("../../pages/audio-circles.tsx", import.meta.url),
  "utf8",
);

describe("spirals scheduling host UI (§11 item 2.10ii)", () => {
  it("the host modal offers Start now and Schedule for later", () => {
    expect(page).toContain("Start now");
    expect(page).toContain("Schedule for later");
    expect(page).toContain('type="datetime-local"');
  });

  it("scheduling posts to the slice-(i) schedule endpoint with a UTC start", () => {
    expect(page).toContain("/schedule`");
    expect(page).toContain("scheduled_start_at: new Date(startAtLocal).toISOString()");
    expect(page).toContain("Spiral scheduled");
  });

  it("device checks run only when starting now, never for scheduling", () => {
    expect(page).toContain('if (when !== "now" || checkedRef.current) return;');
  });

  it("a past start time cannot be scheduled", () => {
    expect(page).toContain("scheduledStartMs > Date.now()");
    expect(page).toContain("Pick a start time in the future");
  });

  it("the host's upcoming sessions are listed and manageable on the discovery page", () => {
    expect(page).toContain("My Scheduled Spirals");
    expect(page).toContain("/api/audio-circles/my-scheduled-sessions`");
    expect(page).toContain("Edit scheduled Spiral");
    expect(page).toContain("Cancel session");
    expect(page).toContain("Confirm cancel");
  });

  it("edits PATCH and cancels POST the scheduled-session endpoints", () => {
    expect(page).toContain("/api/audio-circle-scheduled-sessions/${session.id}`");
    expect(page).toContain('method: "PATCH"');
    expect(page).toContain("/api/audio-circle-scheduled-sessions/${session.id}/cancel`");
  });

  it("scheduled times render in the viewer's local time", () => {
    expect(page).toContain("formatScheduledWhen");
    expect(page).toContain("toLocaleString");
  });

  it("RSVP counts are never rendered as a score or standing signal", () => {
    expect(page).not.toContain("rsvp_count");
  });
});
