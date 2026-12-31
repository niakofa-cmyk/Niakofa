import {
  evaluatePifWeeklyCap,
  PIF_WEEKLY_FRONT_CAP,
  sumPifFrontsInWindow,
  type PifWeeklyFrontRow,
} from "../pif-weekly-cap";

const NOW = new Date("2026-12-31T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000);

function row(partial: Partial<PifWeeklyFrontRow>): PifWeeklyFrontRow {
  return {
    status: "completed",
    pay_it_forward_amount: 30,
    pledge_amount: 30,
    created_at: daysAgo(1),
    ...partial,
  };
}

describe("PIF_WEEKLY_FRONT_CAP", () => {
  it("is three times the $30 per-request front cap", () => {
    expect(PIF_WEEKLY_FRONT_CAP).toBe(90);
  });
});

describe("sumPifFrontsInWindow", () => {
  it("sums positive fronts created inside the rolling 7-day window", () => {
    const rows = [
      row({ created_at: daysAgo(0.5) }),
      row({ pay_it_forward_amount: 20, pledge_amount: 20, created_at: daysAgo(3) }),
      row({ pay_it_forward_amount: 10, pledge_amount: 10, created_at: daysAgo(6.9) }),
    ];
    expect(sumPifFrontsInWindow(rows, NOW)).toBe(60);
  });

  it("excludes rows older than the window and rows in the future", () => {
    const rows = [
      row({ created_at: daysAgo(7.1) }),
      row({ created_at: new Date(NOW.getTime() + 60_000) }),
      row({ pay_it_forward_amount: 25, pledge_amount: 25, created_at: daysAgo(2) }),
    ];
    expect(sumPifFrontsInWindow(rows, NOW)).toBe(25);
  });

  it("excludes cancelled requests — their commitment was released, nothing was drawn", () => {
    const rows = [
      row({ status: "cancelled" }),
      row({ status: "open", pay_it_forward_amount: 15, pledge_amount: 15 }),
    ];
    expect(sumPifFrontsInWindow(rows, NOW)).toBe(15);
  });

  it("counts in-flight and repaid fronts alike — the pool fronted the money either way", () => {
    const rows = [
      row({ status: "claimed", pay_it_forward_amount: 30, pledge_amount: 30 }),
      row({ status: "completed", pay_it_forward_amount: 30, pledge_amount: 30 }),
    ];
    expect(sumPifFrontsInWindow(rows, NOW)).toBe(60);
  });

  it("falls back to pledge_amount on legacy rows and skips $0 fronts", () => {
    const rows = [
      row({ pay_it_forward_amount: null, pledge_amount: 12 }),
      row({ pay_it_forward_amount: 0, pledge_amount: 0 }),
      row({ pay_it_forward_amount: null, pledge_amount: null }),
    ];
    expect(sumPifFrontsInWindow(rows, NOW)).toBe(12);
  });

  it("accepts ISO string timestamps", () => {
    const rows = [row({ created_at: daysAgo(1).toISOString() as unknown as Date })];
    expect(sumPifFrontsInWindow(rows, NOW)).toBe(30);
  });
});

describe("evaluatePifWeeklyCap", () => {
  it("allows a front that brings the window total exactly to the cap", () => {
    expect(evaluatePifWeeklyCap({ front: 30, frontedInWindow: 60 })).toMatchObject({
      allowed: true,
      fronted_in_window: 60,
      weekly_cap: 90,
    });
  });

  it("blocks a front that would push the window total over the cap", () => {
    expect(evaluatePifWeeklyCap({ front: 30, frontedInWindow: 61 }).allowed).toBe(false);
    expect(evaluatePifWeeklyCap({ front: 0.01, frontedInWindow: 90 }).allowed).toBe(false);
  });

  it("always allows a $0 front", () => {
    expect(evaluatePifWeeklyCap({ front: 0, frontedInWindow: 90 }).allowed).toBe(true);
  });
});
