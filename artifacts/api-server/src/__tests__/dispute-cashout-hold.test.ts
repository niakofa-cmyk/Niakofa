import { describe, expect, it } from "@jest/globals";
import {
  ACTIVE_DISPUTE_STATUSES,
  computeDisputeCashoutHoldCents,
  evaluateCashoutAgainstHold,
} from "../lib/dispute-cashout-hold.js";

/**
 * Dispute-stranding contract: a helper paid for a completed job could cash
 * out their whole wallet while a dispute on that job was still open, leaving
 * nothing to repay if the dispute resolved against them. The disputed-only
 * hold helpers below sized that hold. Cashout CREATION is now retired
 * (§11 item 4 — see wallet-cashout-retired.test.ts); these helpers remain
 * pinned because the legacy cashout reconciliation paths still import the
 * shared dispute-status list from this module.
 */
describe("computeDisputeCashoutHoldCents", () => {
  it("sums disputed completed-job amounts in cents", () => {
    expect(computeDisputeCashoutHoldCents([25, 10.5])).toBe(3550);
    expect(computeDisputeCashoutHoldCents([19.99])).toBe(1999);
  });

  it("ignores null, non-positive, and non-finite amounts", () => {
    expect(computeDisputeCashoutHoldCents([null, undefined, 0, -5, NaN])).toBe(0);
    expect(computeDisputeCashoutHoldCents([])).toBe(0);
  });
});

describe("evaluateCashoutAgainstHold", () => {
  it("allows any cashout up to the balance when there is no hold", () => {
    expect(evaluateCashoutAgainstHold({ balance: 100, requestedAmount: 100, holdCents: 0 }))
      .toEqual({ allowed: true, availableCents: 10000, holdCents: 0 });
  });

  it("allows cashing out the balance above the disputed amount", () => {
    expect(evaluateCashoutAgainstHold({ balance: 100, requestedAmount: 75, holdCents: 2500 }))
      .toEqual({ allowed: true, availableCents: 7500, holdCents: 2500 });
  });

  it("blocks a cashout that would drain the held disputed amount", () => {
    expect(evaluateCashoutAgainstHold({ balance: 100, requestedAmount: 76, holdCents: 2500 }).allowed).toBe(false);
    expect(evaluateCashoutAgainstHold({ balance: 25, requestedAmount: 1, holdCents: 2500 }).allowed).toBe(false);
  });

  it("never reports a negative available amount", () => {
    expect(evaluateCashoutAgainstHold({ balance: 10, requestedAmount: 1, holdCents: 2500 }).availableCents).toBe(0);
  });

  it("only counts active dispute statuses as holding", () => {
    expect(ACTIVE_DISPUTE_STATUSES).toEqual(["open", "under_review"]);
  });
});
