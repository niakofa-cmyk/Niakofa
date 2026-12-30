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
});
