import { describe, it, expect } from "@jest/globals";
import { evaluatePayoutOnboardingGate } from "../lib/payout-onboarding-gate";

const READY = { stripe_account_id: "acct_123", payouts_enabled: true };

describe("evaluatePayoutOnboardingGate (payout P3 — onboarding gate at claim)", () => {
  it("does not gate pay_it_forward (pool pays the wallet, not Stripe)", () => {
    const gate = evaluatePayoutOnboardingGate({ paymentType: "pay_it_forward", amount: 40, stripeAccount: null });
    expect(gate.required).toBe(false);
    expect(gate.allowed).toBe(true);
    expect(gate.status).toBe("not_required");
  });

  it("does not gate goodwill or amount-less immediate requests", () => {
    expect(evaluatePayoutOnboardingGate({ paymentType: "goodwill", amount: 0, stripeAccount: null }).allowed).toBe(true);
    expect(evaluatePayoutOnboardingGate({ paymentType: "immediate", amount: 0, stripeAccount: null }).allowed).toBe(true);
    expect(evaluatePayoutOnboardingGate({ paymentType: "immediate", amount: null, stripeAccount: null }).allowed).toBe(true);
    expect(evaluatePayoutOnboardingGate({ paymentType: undefined, amount: 40, stripeAccount: null }).allowed).toBe(true);
  });

  it("allows a paid Pay Now claim when payouts are enabled", () => {
    const gate = evaluatePayoutOnboardingGate({ paymentType: "immediate", amount: 40, stripeAccount: READY });
    expect(gate.required).toBe(true);
    expect(gate.allowed).toBe(true);
    expect(gate.status).toBe("ready");
    expect(gate.missing).toBeNull();
  });

  it("blocks a paid Pay Now claim with no payout account", () => {
    const gate = evaluatePayoutOnboardingGate({ paymentType: "immediate", amount: 40, stripeAccount: null });
    expect(gate.allowed).toBe(false);
    expect(gate.status).toBe("no_account");
    expect(gate.missing).toMatch(/set up your payout account/);
  });

  it("blocks when the account row has no Stripe account id", () => {
    const gate = evaluatePayoutOnboardingGate({
      paymentType: "immediate", amount: 40,
      stripeAccount: { stripe_account_id: null, payouts_enabled: true },
    });
    expect(gate.allowed).toBe(false);
    expect(gate.status).toBe("missing_account_id");
  });

  it("blocks when payouts are not enabled yet", () => {
    const gate = evaluatePayoutOnboardingGate({
      paymentType: "immediate", amount: 40,
      stripeAccount: { stripe_account_id: "acct_123", payouts_enabled: false },
    });
    expect(gate.allowed).toBe(false);
    expect(gate.status).toBe("payouts_disabled");
    expect(gate.missing).toMatch(/payout onboarding/);
  });
});
