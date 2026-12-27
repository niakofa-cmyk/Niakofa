import { describe, expect, it } from "@jest/globals";
import { checkPifReserve, pifCancellationAllowanceCents, pifRequiredReserveCents } from "../lib/pool-reserve.js";

describe("Pay It Forward funded reserve", () => {
  it("reserves full compensation plus the maximum non-stacking cancellation allowance", () => {
    expect(pifCancellationAllowanceCents(2000)).toBe(500); // arrival allowance exceeds the travel cap
    expect(pifCancellationAllowanceCents(20000)).toBe(1500); // arrival allowance capped at $15
    expect(pifRequiredReserveCents(2000)).toBe(2500);
    expect(checkPifReserve({ pledge: 20, unrestrictedBalance: 25, outstandingPledges: 0 }))
      .toEqual({ funded: true, available: 25, required: 25 });
    expect(checkPifReserve({ pledge: 20, unrestrictedBalance: 24.99, outstandingPledges: 0 }))
      .toEqual({ funded: false, available: 24.99, required: 25 });
  });

  it("subtracts in-flight pledges and their allowances, and releases when cancelled", () => {
    const blocked = checkPifReserve({ pledge: 20, unrestrictedBalance: 50, outstandingPledges: 30, outstandingAllowances: 3 });
    expect(blocked).toEqual({ funded: false, available: 17, required: 25 });
    // After the in-flight request cancels (status=cancelled), its commitment leaves the sum.
    const released = checkPifReserve({ pledge: 20, unrestrictedBalance: 50, outstandingPledges: 0, outstandingAllowances: 0 });
    expect(released.funded).toBe(true);
  });

  it("never reports negative availability when over-committed", () => {
    expect(checkPifReserve({ pledge: 1, unrestrictedBalance: 4.55, outstandingPledges: 40 }))
      .toEqual({ funded: false, available: 0, required: 1.25 });
  });
});
