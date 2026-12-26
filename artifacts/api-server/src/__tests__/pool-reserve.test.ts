import { describe, expect, it } from "@jest/globals";
import { checkPifReserve } from "../lib/pool-reserve.js";

describe("Pay It Forward funded reserve", () => {
  it("funds a pledge the unrestricted balance covers", () => {
    expect(checkPifReserve({ pledge: 20, unrestrictedBalance: 50, outstandingPledges: 0 }))
      .toEqual({ funded: true, available: 50 });
  });

  it("subtracts pledges already committed to in-flight requests", () => {
    expect(checkPifReserve({ pledge: 20, unrestrictedBalance: 50, outstandingPledges: 35 }))
      .toEqual({ funded: false, available: 15 });
  });

  it("never reports negative availability when over-committed", () => {
    expect(checkPifReserve({ pledge: 1, unrestrictedBalance: 4.55, outstandingPledges: 40 }))
      .toEqual({ funded: false, available: 0 });
  });

  it("funds a pledge exactly equal to availability, cent-exact", () => {
    expect(checkPifReserve({ pledge: 15.1, unrestrictedBalance: 50.2, outstandingPledges: 35.1 }).funded)
      .toBe(true);
  });
});
