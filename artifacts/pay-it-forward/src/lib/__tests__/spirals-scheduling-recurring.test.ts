import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// §11 item (2.10)(vi): recurring series UI. The Host a Spiral modal's
// schedule mode offers "Repeat weekly" with a week count; My Scheduled
// Spirals labels series occurrences and offers a two-step End series
// (future occurrences cancelled, RSVP'd users notified by the server);
// Upcoming discovery labels series occurrences too. Cancelling one
// occurrence stays the plain per-session cancel — the series survives.
const page = readFileSync(
  new URL("../../pages/audio-circles.tsx", import.meta.url),
  "utf8",
);
const upcoming = readFileSync(
  new URL("../../components/ScheduledSpirals.tsx", import.meta.url),
  "utf8",
);

describe("spirals scheduling recurring series UI (§11 item 2.10vi)", () => {
  it("the host modal offers a weekly repeat with an occurrence count", () => {
    expect(page).toContain("Repeat weekly");
    expect(page).toContain("repeat_weekly: { occurrences: repeatCount }");
    expect(page).toContain("You can skip a single week or end the series any time.");
  });

  it("the schedule toast reports a series when the API returns several sessions", () => {
    expect(page).toContain('"Weekly series scheduled"');
    expect(page).toContain("data.scheduled_sessions.length");
  });

  it("My Scheduled labels series occurrences and offers a two-step End series", () => {
    expect(page).toContain("Weekly series");
    expect(page).toContain("session ${session.series_index}");
    expect(page).toContain("/api/audio-circle-scheduled-series/${session.series_id}/end`");
    expect(page).toContain("Confirm end series");
    expect(page).toContain("everyone who signed up was notified");
  });

  it("Upcoming discovery labels series occurrences", () => {
    expect(upcoming).toContain("Weekly series");
    expect(upcoming).toContain("series_id: string | null");
  });

  it("RSVP counts are never rendered as a score or standing signal", () => {
    expect(page).not.toContain("rsvp_count");
    expect(upcoming).not.toContain("rsvp_count");
  });
});
