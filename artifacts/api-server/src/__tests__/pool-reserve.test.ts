import { describe, expect, it } from "@jest/globals";
import { checkPifReserve, pifCancellationAllowanceCents, pifRequiredReserveCents } from "../lib/pool-reserve.js";

describe("Pay It Forward funded reserve", () => {
  it("reserves full accepted compensation plus the 10%/$10 cancellation allowance", () => {
    expect(pifCancellationAllowanceCents(2000)).toBe(200);
    expect(pifCancellationAllowanceCents(20000)).toBe(1000); // capped at $10
    expect(pifRequiredReserveCents(2000)).toBe(2200);
    expect(checkPifReserve({ pledge: 20, unrestrictedBalance: 22, outstandingPledges: 0 }))
      .toEqual({ funded: true, available: 22, required: 22 });
    expect(checkPifReserve({ pledge: 20, unrestrictedBalance: 21.99, outstandingPledges: 0 }))
      .toEqual({ funded: false, available: 21.99, required: 22 });
  });

  it("subtracts in-flight pledges and their allowances, and releases when cancelled", () => {
    const blocked = checkPifReserve({ pledge: 20, unrestrictedBalance: 50, outstandingPledges: 30, outstandingAllowances: 3 });
    expect(blocked).toEqual({ funded: false, available: 17, required: 22 });
    // After the in-flight request cancels (status=cancelled), its commitment leaves the sum.
    const released = checkPifReserve({ pledge: 20, unrestrictedBalance: 50, outstandingPledges: 0, outstandingAllowances: 0 });
    expect(released.funded).toBe(true);
  });

  it("never reports negative availability when over-committed", () => {
    expect(checkPifReserve({ pledge: 1, unrestrictedBalance: 4.55, outstandingPledges: 40 }))
      .toEqual({ funded: false, available: 0, required: 1.1 });
  });
});
