import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Payments HIGH (guaranteed-pay copy): a request's payment_type only says
// HOW it would be paid, never that money has been paid or secured. Badges
// must name the payment method ("Pay Now" / "Pay It Forward"), never claim
// a completed or guaranteed payment ("Paid" / "Pool pays" / "guaranteed") —
// an unpaid, refunded or emergency Pay Now request is not paid, and a Pay
// It Forward request is funded only after the pool actually reserves it.
const card = readFileSync(new URL("../../components/RequestCard.tsx", import.meta.url), "utf8");
const browse = readFileSync(new URL("../../pages/requests-browse.tsx", import.meta.url), "utf8");
const helperDashboard = readFileSync(new URL("../../pages/helper-dashboard.tsx", import.meta.url), "utf8");
const requestActive = readFileSync(new URL("../../pages/request-active.tsx", import.meta.url), "utf8");

describe("request payment badge copy", () => {
  it("labels Pay Now requests as Pay Now, never Paid", () => {
    expect(card).toContain("Pay Now");
    expect(card).not.toContain("> Paid");
    expect(browse).toContain('immediate:      { label: "Pay Now"');
    expect(browse).not.toContain('label: "Paid"');
  });

  it("labels Pay It Forward requests by method, never as pool-paid", () => {
    expect(browse).toContain('pay_it_forward: { label: "Pay It Forward"');
    expect(browse).not.toContain("Pool pays");
  });

  it("shows helper earnings estimates without promising guaranteed pay", () => {
    expect(card).not.toContain("guaranteed`");
    expect(card).not.toContain("pool guarantee");
    expect(card).toContain("Goodwill / community support");
  });

  // Secured-funding stacking (payment redesign item 1, adopted 2026-12-30):
  // helper-facing surfaces may advertise only funds actually secured for the
  // request. A Pay It Forward pledge is not secured at broadcast (the pool
  // front is not yet reserved), so no surface may present it as pool-paid,
  // pool-guaranteed, or as a projected dollar figure from hours × rate.
  it("helper dashboard never advertises PIF requests as pool-paid or pool-guaranteed", () => {
    expect(helperDashboard).not.toContain("Pool pays");
    expect(helperDashboard).not.toContain("Pool guarantees");
    expect(helperDashboard).not.toContain("your projected pay");
    expect(helperDashboard).toContain("Pledges $");
  });

  it("request card shows PIF duration without an unsecured dollar estimate", () => {
    expect(card).not.toContain("est. $");
    expect(card).not.toContain("* 15");
  });

  it("active-request Help Chain never promises pool pay without a pledge", () => {
    expect(requestActive).not.toContain("Pool pays you on completion");
    expect(requestActive).not.toContain("Instant Pay");
    expect(requestActive).toContain("fronts the requester's pledge");
    expect(requestActive).toContain("not paid work");
  });
});
