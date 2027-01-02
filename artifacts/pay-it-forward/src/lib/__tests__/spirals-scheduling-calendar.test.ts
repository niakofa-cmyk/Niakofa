import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// §11 item (2.10)(vii): calendar invites UI. Upcoming discovery cards and
// the host's My Scheduled Spirals both offer "Add to Calendar", which
// downloads the server-generated .ics for that scheduled session (auth
// headers ride along; the server refuses cancelled/expired sessions and
// the helper surfaces that honestly).
const upcoming = readFileSync(
  new URL("../../components/ScheduledSpirals.tsx", import.meta.url),
  "utf8",
);
const page = readFileSync(
  new URL("../../pages/audio-circles.tsx", import.meta.url),
  "utf8",
);

describe("spirals scheduling calendar invites UI (§11 item 2.10vii)", () => {
  it("the shared helper downloads the .ics from the server endpoint", () => {
    expect(upcoming).toContain("export async function downloadSpiralCalendarInvite(sessionId: number)");
    expect(upcoming).toContain("/api/audio-circle-scheduled-sessions/${sessionId}/calendar.ics`");
    expect(upcoming).toContain('anchor.download = `niakofa-spiral-${sessionId}.ics`');
    expect(upcoming).toContain("Couldn't get the calendar file");
  });

  it("Upcoming discovery cards offer Add to Calendar for every session", () => {
    expect(upcoming).toContain("Add to Calendar");
    expect(upcoming).toContain("onClick={() => void downloadSpiralCalendarInvite(session.id)}");
    expect(upcoming).toContain("CalendarPlus");
  });

  it("My Scheduled Spirals offers Add to Calendar on upcoming sessions", () => {
    expect(page).toContain("downloadSpiralCalendarInvite");
    expect(page).toContain("onClick={() => void downloadSpiralCalendarInvite(session.id)}");
    expect(page).toContain("Add to Calendar");
  });

  it("RSVP counts are still never rendered", () => {
    expect(upcoming).not.toContain("rsvp_count");
    expect(page).not.toContain("rsvp_count");
  });
});
