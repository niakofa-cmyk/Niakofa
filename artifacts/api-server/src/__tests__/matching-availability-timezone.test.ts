import { isHelperAvailableNow, computeMatchScore } from "../lib/matching";

// Helper picked Mon 9:00–17:00 local (America/Chicago).
const windows = [{ day_of_week: 1, start_min: 9 * 60, end_min: 17 * 60 }];

describe("isHelperAvailableNow timezone handling", () => {
  it("evaluates windows in the helper's timezone, not UTC", () => {
    // 2026-12-28 is a Monday. 16:00 UTC = 10:00 CST -> inside 9–17 Central.
    const now = new Date("2026-12-28T16:00:00Z");
    expect(isHelperAvailableNow(windows, now, "America/Chicago")).toBe(true);
    // 10:00 UTC = 04:00 CST -> outside, even though 10:00 is inside 9–17 UTC.
    const earlyUtc = new Date("2026-12-28T10:00:00Z");
    expect(isHelperAvailableNow(windows, earlyUtc, "America/Chicago")).toBe(false);
  });

  it("uses the helper's weekday across the date line", () => {
    // 2026-12-29T02:00Z is Tuesday UTC but Monday 20:00 CST (outside 9–17);
    // a Monday-evening window should match in Central only.
    const evening = [{ day_of_week: 1, start_min: 19 * 60, end_min: 21 * 60 }];
    const now = new Date("2026-12-29T02:00:00Z");
    expect(isHelperAvailableNow(evening, now, "America/Chicago")).toBe(true);
    expect(isHelperAvailableNow(evening, now, "UTC")).toBe(false);
  });

  it("falls back to the server clock for missing/invalid timezone", () => {
    const now = new Date("2026-12-28T16:00:00Z");
    expect(isHelperAvailableNow(windows, now, "Not/AZone")).toBe(
      isHelperAvailableNow(windows, now),
    );
    expect(isHelperAvailableNow([], now, "America/Chicago")).toBe(false);
  });

  it("computeMatchScore awards the availability bonus via signals.timeZone", () => {
    const now = new Date("2026-12-28T16:00:00Z"); // Mon 10:00 CST
    const withTz = computeMatchScore(
      { helper_skills: [], specialties: [] }, "groceries", "medium", 5, windows, now,
      { timeZone: "America/Chicago" },
    );
    expect(withTz.is_available_now).toBe(true);
    expect(withTz.reasons).toContain("available now");
    const wrongTz = computeMatchScore(
      { helper_skills: [], specialties: [] }, "groceries", "medium", 5, windows,
      new Date("2026-12-28T10:00:00Z"), { timeZone: "America/Chicago" },
    );
    expect(wrongTz.is_available_now).toBe(false);
  });
});
