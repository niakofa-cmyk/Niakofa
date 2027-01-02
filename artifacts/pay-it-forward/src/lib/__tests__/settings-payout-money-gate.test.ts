import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Member Payout Setup money gate (admin settings consolidation,
// owner-adopted 2027-01-02 10:24 CT, pulled into the hardening
// remainder). Settings offered every member a "Connect with Stripe"
// payout flow even though money movement is OFF: the server money gate
// already 403s POST /stripe/connect/onboard, but the UI invited an
// action that could never succeed — and under the free mutual-aid model
// helpers are volunteers who are never paid, so there is no payout to
// set up. PayoutSetup now verifies the server's money_movement
// attestation from /api/healthz before rendering any Stripe surface,
// fail-closed: unverified or "off" renders the honest paused state and
// makes no Stripe connect/status call at all.
const settings = readFileSync(
  new URL("../../pages/settings.tsx", import.meta.url),
  "utf8",
);
const payoutAt = settings.indexOf("function PayoutSetup");
const payout = settings.slice(payoutAt, payoutAt + 7000);

describe("settings payout setup money gate", () => {
  it("verifies money movement from the healthz attestation", () => {
    expect(payout).toContain("/api/healthz");
    expect(payout).toContain('data?.money_movement === "on"');
    expect(payout).toContain("setMoneyMovementOn(false)");
  });

  it("makes no Stripe status call until money movement is verified on", () => {
    expect(payout).toContain("if (moneyMovementOn !== true) return;");
    const guardAt = payout.indexOf("if (moneyMovementOn !== true) return;");
    const statusFetchAt = payout.indexOf("/api/stripe/connect/status/");
    expect(guardAt).toBeGreaterThan(-1);
    expect(statusFetchAt).toBeGreaterThan(guardAt);
  });

  it("guards the connect handler the same way", () => {
    const handlerAt = payout.indexOf("const handleConnectStripe");
    const handler = payout.slice(handlerAt, handlerAt + 300);
    expect(handler).toContain("if (moneyMovementOn !== true) return;");
  });

  it("renders the honest paused state instead of a connect button when off", () => {
    expect(payout).toContain('moneyMovementOn === false');
    expect(payout).toContain("Payouts are not active on Niakofa right now.");
    expect(payout).toContain(
      "Neighbors help as volunteers and are never paid for helping.",
    );
  });
});
