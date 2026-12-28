import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const stripePath = new URL("../routes/stripe.ts", import.meta.url);

// The Stripe webhook granted +2 trust on every partial Pay It Forward
// repayment, so splitting one repayment into many tiny PaymentIntents
// farmed trust_score to the cap (same bug fixed on the self-service
// pledge-repay route). The boost is for honouring the pledge in full.
describe("stripe pledge repayment trust boost", () => {
  it("derives completion from the guarded pledge_paid update", async () => {
    const src = await fs.readFile(stripePath, "utf8");
    expect(src).toMatch(/const pledgeCompleted =/);
    expect(src).toMatch(/pledgeRow\.pledge_paid/);
    expect(src).toMatch(/return \{ claimed: true, pledgeCompleted \}/);
  });

  it("grants the boost only when the payment completes the pledge", async () => {
    const src = await fs.readFile(stripePath, "utf8");
    expect(src).toMatch(
      /if \(txRow\.requester_id && settlement\.pledgeCompleted\)/,
    );
    expect(src).not.toMatch(/settlementClaimed/);
  });
});
