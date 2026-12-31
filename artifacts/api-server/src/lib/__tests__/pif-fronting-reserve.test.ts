import { describe, it, expect } from "@jest/globals";
import {
  PIF_FRONTING_RESERVE_EARMARK_SHARE,
  frontingReserveEarmark,
  computeFrontingReserveBalance,
  frontFitsFrontingReserve,
} from "../pif-fronting-reserve";

// PIF fronting reserve (adopted design): pool fronts draw ONLY from a
// revolving bucket endowed by ~70% of general contributions, recycled
// by repayments at 100%, and drawn down by pool-leg fronts.
describe("frontingReserveEarmark", () => {
  it("earmarks 70% of a general contribution, rounded to cents", () => {
    expect(PIF_FRONTING_RESERVE_EARMARK_SHARE).toBe(0.7);
    expect(frontingReserveEarmark(100)).toBe(70);
    expect(frontingReserveEarmark(10.05)).toBe(7.04);
    expect(frontingReserveEarmark(2.05)).toBe(1.43);
  });

  it("earmarks nothing for non-positive or non-finite amounts", () => {
    expect(frontingReserveEarmark(0)).toBe(0);
    expect(frontingReserveEarmark(-50)).toBe(0);
    expect(frontingReserveEarmark(Number.NaN)).toBe(0);
  });
});

describe("computeFrontingReserveBalance", () => {
  it("is contributions earmark + repayments − fronts drawn", () => {
    expect(
      computeFrontingReserveBalance({
        generalContributions: 1000,
        repayments: 120,
        poolFrontsDrawn: 300,
        unrestrictedBalance: 5000,
      }),
    ).toBe(520);
  });

  it("recycles repayments at 100% — a repaid front restores the reserve", () => {
    const before = computeFrontingReserveBalance({
      generalContributions: 100,
      repayments: 0,
      poolFrontsDrawn: 30,
      unrestrictedBalance: 70,
    });
    const after = computeFrontingReserveBalance({
      generalContributions: 100,
      repayments: 30,
      poolFrontsDrawn: 30,
      unrestrictedBalance: 100,
    });
    expect(before).toBe(40);
    expect(after).toBe(70);
  });

  it("never exceeds the unrestricted balance — the bucket is inside the pool", () => {
    expect(
      computeFrontingReserveBalance({
        generalContributions: 1000,
        repayments: 500,
        poolFrontsDrawn: 0,
        unrestrictedBalance: 250,
      }),
    ).toBe(250);
  });

  it("never goes negative when legacy fronts exceed earmarked inflows", () => {
    expect(
      computeFrontingReserveBalance({
        generalContributions: 10,
        repayments: 0,
        poolFrontsDrawn: 90,
        unrestrictedBalance: 500,
      }),
    ).toBe(0);
  });

  it("is zero when the pool itself is empty", () => {
    expect(
      computeFrontingReserveBalance({
        generalContributions: 0,
        repayments: 0,
        poolFrontsDrawn: 0,
        unrestrictedBalance: 0,
      }),
    ).toBe(0);
  });
});

describe("frontFitsFrontingReserve", () => {
  it("allows a front at or under the reserve, rejects one above it", () => {
    expect(frontFitsFrontingReserve(30, 30)).toBe(true);
    expect(frontFitsFrontingReserve(29.99, 30)).toBe(true);
    expect(frontFitsFrontingReserve(30.01, 30)).toBe(false);
  });

  it("a $0 pool portion (fully sponsor-funded) always fits", () => {
    expect(frontFitsFrontingReserve(0, 0)).toBe(true);
  });
});
