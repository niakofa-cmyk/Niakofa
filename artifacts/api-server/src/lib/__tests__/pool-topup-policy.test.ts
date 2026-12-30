import { describe, expect, it } from "@jest/globals";
import { computeGuaranteedMinimumTopUp, computeQueuedPendingMinimumOwed } from "../pool-topup-policy";

describe("computeGuaranteedMinimumTopUp (payout P2: 1x top-up, paid only)", () => {
  it("tops up the full gap when it is under 1x the requester's payment", () => {
    expect(computeGuaranteedMinimumTopUp({ paymentType: "immediate", requesterPaid: 20, effectivePaid: 20, minimum: 25 })).toBe(5);
  });

  it("caps the top-up at 1x what the requester paid", () => {
    // Minimum $25, requester paid $10, nothing counted yet toward the
    // floor beyond the payment itself in the immediate flow — here the
    // gap below the minimum is $15 but the pool matches at most $10.
    expect(computeGuaranteedMinimumTopUp({ paymentType: "immediate", requesterPaid: 10, effectivePaid: 10, minimum: 25 })).toBe(10);
  });

  it("applies to pay_it_forward when a pledge was fronted", () => {
    expect(computeGuaranteedMinimumTopUp({ paymentType: "pay_it_forward", requesterPaid: 8, effectivePaid: 8, minimum: 12 })).toBe(4);
    expect(computeGuaranteedMinimumTopUp({ paymentType: "pay_it_forward", requesterPaid: 8, effectivePaid: 0, minimum: 30 })).toBe(8);
  });

  it("attaches nothing to zero-pay requests (1x of $0 is $0)", () => {
    expect(computeGuaranteedMinimumTopUp({ paymentType: "goodwill", requesterPaid: 0, effectivePaid: 0, minimum: 25 })).toBe(0);
    expect(computeGuaranteedMinimumTopUp({ paymentType: "goodwill", requesterPaid: null, effectivePaid: 0, minimum: 25 })).toBe(0);
    expect(computeGuaranteedMinimumTopUp({ paymentType: "pay_it_forward", requesterPaid: 0, effectivePaid: 0, minimum: 25 })).toBe(0);
    expect(computeGuaranteedMinimumTopUp({ paymentType: "immediate", requesterPaid: null, effectivePaid: 0, minimum: 25 })).toBe(0);
  });

  it("pays nothing when the minimum is already met or is zero", () => {
    expect(computeGuaranteedMinimumTopUp({ paymentType: "immediate", requesterPaid: 30, effectivePaid: 30, minimum: 25 })).toBe(0);
    expect(computeGuaranteedMinimumTopUp({ paymentType: "immediate", requesterPaid: 30, effectivePaid: 0, minimum: 0 })).toBe(0);
  });

  it("rounds to cents", () => {
    expect(computeGuaranteedMinimumTopUp({ paymentType: "immediate", requesterPaid: 7.77, effectivePaid: 7.77, minimum: 10 })).toBe(2.23);
  });
});

describe("computeQueuedPendingMinimumOwed (insufficient-pool queue honors the same 1x cap)", () => {
  it("queues the capped top-up, not minimum - pledge, when the PIF front failed", () => {
    // Audit-lane regression case (PR #107): pledge $8, minimum $30, pool
    // front never paid (effectivePaid 0). The old queue path stored
    // minimum - pledge = $22 owed; the capped top-up is $8.
    expect(computeQueuedPendingMinimumOwed({ paymentType: "pay_it_forward", requesterPaid: 8, effectivePaid: 0, minimum: 30 })).toBe(8);
  });

  it("queues the capped top-up when the PIF front did pay", () => {
    // Front paid the $8 pledge toward the floor; old queue path still
    // stored minimum - pledge = $22. The amount that failed to pay is the
    // capped top-up ($8), so that is all the queue may hold.
    expect(computeQueuedPendingMinimumOwed({ paymentType: "pay_it_forward", requesterPaid: 8, effectivePaid: 8, minimum: 30 })).toBe(8);
  });

  it("matches the live top-up for immediate requests", () => {
    const input = { paymentType: "immediate", requesterPaid: 10, effectivePaid: 10, minimum: 25 };
    expect(computeQueuedPendingMinimumOwed(input)).toBe(computeGuaranteedMinimumTopUp(input));
    expect(computeQueuedPendingMinimumOwed(input)).toBe(10);
  });

  it("queues nothing for zero-pay requests", () => {
    expect(computeQueuedPendingMinimumOwed({ paymentType: "goodwill", requesterPaid: 0, effectivePaid: 0, minimum: 30 })).toBe(0);
    expect(computeQueuedPendingMinimumOwed({ paymentType: "pay_it_forward", requesterPaid: 0, effectivePaid: 0, minimum: 30 })).toBe(0);
  });
});
