import { readFileSync } from "node:fs";
import {
  buildSpiralCalendarInvite,
  escapeIcsText,
  formatIcsUtc,
  SPIRAL_SESSION_DURATION_MS,
} from "../lib/spiral-calendar-invite";

const routes = readFileSync(new URL("../routes/audio-circles.ts", import.meta.url), "utf8");

// §11 item (2.10) Spirals scheduling, slice (vii) — calendar invites.
// Scheduled-session surfaces offer "Add to Calendar" as a standard .ics
// generated server-side from the scheduled-session record (edits and
// cancellations regenerate correctly on the next download); no external
// calendar API. The invite carries title, description, start/end in UTC,
// and the canonical live-room link once started (the discovery link
// before start).
describe("spirals scheduling calendar invites (§11 item 2.10vii)", () => {
  const start = new Date("2027-01-08T18:30:00.000Z");
  const now = new Date("2027-01-01T12:00:00.000Z");

  it("builds a well-formed VEVENT with UTC start/end one hour apart", () => {
    const ics = buildSpiralCalendarInvite({
      scheduledSessionId: 42,
      circleId: 7,
      title: "Neighborhood check-in",
      description: "Bring updates",
      topic: "Mutual aid",
      circleName: "Fort Worth Spiral",
      hostName: "Dee",
      scheduledStartAt: start,
    }, now);
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics).toContain("VERSION:2.0");
    expect(ics).toContain("UID:spiral-scheduled-42@niakofa.com");
    expect(ics).toContain(`DTSTAMP:${formatIcsUtc(now)}`);
    expect(ics).toContain("DTSTART:20270108T183000Z");
    expect(ics).toContain("DTEND:20270108T193000Z");
    expect(ics).toContain("SUMMARY:Neighborhood check-in");
    expect(ics).toContain("STATUS:CONFIRMED");
    expect(ics.trimEnd().endsWith("END:VCALENDAR")).toBe(true);
    expect(SPIRAL_SESSION_DURATION_MS).toBe(60 * 60 * 1000);
  });

  it("points at discovery before start and the canonical room link once started", () => {
    const before = buildSpiralCalendarInvite({
      scheduledSessionId: 1, circleId: 7, title: "T", scheduledStartAt: start,
    }, now);
    expect(before).toContain("URL:https://www.niakofa.com/audio-spirals");
    const after = buildSpiralCalendarInvite({
      scheduledSessionId: 1, circleId: 7, title: "T", scheduledStartAt: start, startedSessionId: 99,
    }, now);
    expect(after).toContain("URL:https://www.niakofa.com/audio-spiral/99");
  });

  it("escapes text values so commas, semicolons and newlines cannot break the file", () => {
    expect(escapeIcsText("a,b;c\\d\ne")).toBe("a\\,b\\;c\\\\d\\ne");
    const ics = buildSpiralCalendarInvite({
      scheduledSessionId: 2, circleId: 7, title: "Food, rides; help", scheduledStartAt: start,
    }, now);
    expect(ics).toContain("SUMMARY:Food\\, rides\\; help");
  });

  it("folds long lines to the 75-octet limit", () => {
    const ics = buildSpiralCalendarInvite({
      scheduledSessionId: 3,
      circleId: 7,
      title: "A very long scheduled Spiral title that keeps going and going and going past the limit",
      scheduledStartAt: start,
    }, now);
    for (const line of ics.split("\r\n")) {
      expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(75);
    }
  });

  it("the route serves the invite only for a still-scheduled session", () => {
    expect(routes).toContain('router.get("/audio-circle-scheduled-sessions/:id/calendar.ics", requireAuth, requireApproved, generalApiLimiter');
    expect(routes).toContain("buildSpiralCalendarInvite({");
    expect(routes).toContain('res.setHeader("Content-Type", "text/calendar; charset=utf-8")');
    expect(routes).toContain("This scheduled Spiral has been cancelled");
    expect(routes).toContain("This scheduled Spiral has expired");
    // Blocked pairs get the generic 404, matching RSVP.
    expect(routes).toContain("await isBlockedBetween(req.authenticatedUserId!, row.host_id)");
  });
});
