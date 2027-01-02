import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// §11 item (2.10)(iii): discovery for scheduled Spirals — an "Upcoming"
// section on the /audio-spirals discovery page and in the Community Spirals
// tab, chronological with local-time display and RSVP ("notify me") buttons,
// plus a followed-spaces view on the discovery page's Following section.
// RSVP is a notification signup only: its count is never rendered.
const component = readFileSync(
  new URL("../../components/ScheduledSpirals.tsx", import.meta.url),
  "utf8",
);
const page = readFileSync(
  new URL("../../pages/audio-circles.tsx", import.meta.url),
  "utf8",
);
const tab = readFileSync(
  new URL("../../components/CommunitySpiralsTab.tsx", import.meta.url),
  "utf8",
);

describe("spirals scheduling discovery (§11 item 2.10iii)", () => {
  it("the shared section loads every upcoming session from the slice-(i) endpoint", () => {
    expect(component).toContain("/api/audio-circles/scheduled-sessions`");
    expect(component).toContain("Upcoming Spirals");
  });

  it("sessions render chronologically in the viewer's local time", () => {
    expect(component).toContain("scheduled_start_at.localeCompare");
    expect(component).toContain("formatUpcomingWhen");
    expect(component).toContain("toLocaleString");
    expect(component).toContain("your local time");
  });

  it("RSVP toggles through the rsvp / unrsvp endpoints", () => {
    expect(component).toContain('"rsvp" : "unrsvp"');
    expect(component).toContain("/api/audio-circle-scheduled-sessions/${session.id}/");
    expect(component).toContain("Notify me");
    expect(component).toContain("Notifications on");
    expect(component).toContain("viewer_rsvp");
  });

  it("the host sees a hosting label instead of an RSVP button", () => {
    expect(component).toContain("You're hosting this one");
    expect(component).toContain("session.is_host");
  });

  it("RSVP counts are never rendered as a score or standing signal", () => {
    expect(component).not.toContain("rsvp_count");
    expect(component).toContain("notification signup only");
  });

  it("the discovery page shows Upcoming in Discover and in the Following view", () => {
    expect(page).toContain("<UpcomingSpiralsSection />");
    expect(page).toContain("Upcoming in Spirals you follow");
    expect(page).toContain("circleIds={followedCircles.map((c) => c.id)}");
  });

  it("the Community Spirals tab shows the Upcoming section", () => {
    expect(tab).toContain("UpcomingSpiralsSection");
    expect(tab).toContain("<UpcomingSpiralsSection />");
  });
});
