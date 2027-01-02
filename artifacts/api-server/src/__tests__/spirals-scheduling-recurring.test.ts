import { readFileSync } from "node:fs";

const routes = readFileSync(new URL("../routes/audio-circles.ts", import.meta.url), "utf8");
const cancellation = readFileSync(new URL("../lib/spiral-scheduled-cancellation.ts", import.meta.url), "utf8");
const schema = readFileSync(new URL("../../../../lib/db/src/schema/audio-circles.ts", import.meta.url), "utf8");
const migration = readFileSync(new URL("../../../../lib/db/migrations/0224_spiral_scheduled_series.sql", import.meta.url), "utf8");

// §11 item (2.10) Spirals scheduling, slice (vi) — recurring series. A
// host can schedule a weekly series in the same space; each occurrence
// is its own scheduled session (own RSVP / notifications / lifecycle);
// the host can cancel or skip one occurrence without ending the series,
// and can end the series — future occurrences are cancelled honestly
// and their RSVP'd users are notified. No standing / rewards signal.
describe("spirals scheduling recurring series (§11 item 2.10vi)", () => {
  it("migration 0224 + schema carry the series grouping columns", () => {
    expect(migration).toContain('"series_id" text');
    expect(migration).toContain('"series_index" integer');
    expect(schema).toContain('series_id:       text("series_id")');
    expect(schema).toContain('series_index:    integer("series_index")');
  });

  it("the schedule body accepts a weekly repeat by count or end date", () => {
    expect(routes).toContain("repeat_weekly: z.object({");
    expect(routes).toContain("occurrences: z.number().int().min(2).max(52).optional()");
    expect(routes).toContain("until: ScheduledStartAt.optional()");
    expect(routes).toContain("MAX_SERIES_OCCURRENCES = 52");
  });

  it("a series mints one series_id and one row per weekly occurrence", () => {
    expect(routes).toContain("const seriesId = startsOrError.length > 1 ? randomUUID() : null");
    expect(routes).toContain("series_index: seriesId ? i + 1 : null");
    expect(routes).toContain("WEEK_MS = 7 * 24 * 60 * 60 * 1000");
    // The last occurrence must stay inside the schedule horizon.
    expect(routes).toContain("the last occurrence of the series is too far in the future");
    // Single (non-series) scheduling keeps its response shape.
    expect(routes).toContain("scheduled_sessions: serialized");
    expect(routes).toContain("series_id: seriesId");
  });

  it("cancellation is a compare-and-swap that notifies RSVPs and releases them", () => {
    expect(cancellation).toContain('status: "cancelled", cancelled_at: now');
    expect(cancellation).toContain('eq(audioCircleScheduledSessionsTable.status, "scheduled")');
    expect(cancellation).toContain("if (!claimed) return null");
    expect(cancellation).toContain('title: "A scheduled Spiral was cancelled"');
    expect(cancellation).toContain("delete(audioCircleScheduledRsvpsTable)");
    // The host is not pushed about their own cancellation.
    expect(cancellation).toContain("if (rsvp.user_id === row.host_id) continue");
  });

  it("the single-occurrence cancel route goes through the notifying helper", () => {
    expect(routes).toContain("const updated = await cancelSpiralScheduledSession(row)");
  });

  it("ending a series is host-only and cancels only future occurrences", () => {
    expect(routes).toContain('router.post("/audio-circle-scheduled-series/:seriesId/end"');
    expect(routes).toContain("Only the host can end this series");
    expect(routes).toContain("const cancelled = await endSpiralScheduledSeries(seriesId)");
    expect(routes).toContain("cancelled_count: cancelled.length");
    expect(cancellation).toContain("export async function endSpiralScheduledSeries");
    expect(cancellation).toContain("if (row.scheduled_start_at.getTime() <= now.getTime()) continue");
  });
});
