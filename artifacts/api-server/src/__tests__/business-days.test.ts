import { describe, expect, it } from "@jest/globals";
import { addCancellationBusinessDays } from "../lib/business-days";

describe("cancellation business-day deadlines", () => {
  it("excludes weekends and observed federal holidays", () => {
    const due = addCancellationBusinessDays(new Date("2026-12-28T15:00:00Z"), 5);
    expect(due.toISOString()).toBe("2027-01-05T23:00:00.000Z");
  });

  it("uses Central Time after the daylight-saving transition", () => {
    const due = addCancellationBusinessDays(new Date("2027-03-12T22:00:00Z"), 1);
    expect(due.toISOString()).toBe("2027-03-15T22:00:00.000Z");
  });

  it("returns a 5 p.m. Central deadline for zero days", () => {
    const due = addCancellationBusinessDays(new Date("2027-01-15T10:00:00Z"), 0);
    expect(due.toISOString()).toBe("2027-01-15T23:00:00.000Z");
  });
});
