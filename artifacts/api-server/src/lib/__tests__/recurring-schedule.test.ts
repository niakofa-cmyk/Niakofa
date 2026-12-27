import { computeNextFireAt, TIME_OF_DAY_PATTERN } from "../recurring-schedule";

// Saturday 2026-12-26 22:49 local.
const FROM = new Date(2026, 11, 26, 22, 49, 0, 0);

describe("computeNextFireAt", () => {
  it("weekly with a valid weekday lands on that weekday in the future", () => {
    const next = computeNextFireAt("weekly", 2, "09:00", FROM); // Tuesday
    expect(next.getDay()).toBe(2);
    expect(next.getTime()).toBeGreaterThan(FROM.getTime());
    expect(next.getHours()).toBe(9);
  });

  it("fractional day_of_week does not hang and is ignored", () => {
    const next = computeNextFireAt("weekly", 2.5, "09:00", FROM);
    expect(next.getTime()).toBeGreaterThan(FROM.getTime());
  });

  it("out-of-range day_of_week is ignored", () => {
    for (const day of [-1, 7, 99, Number.NaN]) {
      const next = computeNextFireAt("weekly", day, "09:00", FROM);
      expect(next.getTime()).toBeGreaterThan(FROM.getTime());
    }
  });

  it("invalid stored time_of_day falls back to 09:00 instead of rolling days", () => {
    const next = computeNextFireAt("daily", null, "99:99", FROM);
    expect(next.getHours()).toBe(9);
    expect(next.getMinutes()).toBe(0);
    expect(next.getTime()).toBeGreaterThan(FROM.getTime());
    expect(next.getTime() - FROM.getTime()).toBeLessThan(24 * 60 * 60 * 1000);
  });

  it("daily later today stays today", () => {
    const morning = new Date(2026, 11, 26, 8, 0, 0, 0);
    const next = computeNextFireAt("daily", null, "09:30", morning);
    expect(next.getDate()).toBe(26);
    expect(next.getHours()).toBe(9);
    expect(next.getMinutes()).toBe(30);
  });
});

describe("TIME_OF_DAY_PATTERN", () => {
  it("accepts valid 24-hour times and rejects rollovers", () => {
    for (const ok of ["00:00", "09:00", "23:59"]) {
      expect(TIME_OF_DAY_PATTERN.test(ok)).toBe(true);
    }
    for (const bad of ["24:00", "99:99", "12:60", "9:00", "09:0", "ab:cd"]) {
      expect(TIME_OF_DAY_PATTERN.test(bad)).toBe(false);
    }
  });
});
