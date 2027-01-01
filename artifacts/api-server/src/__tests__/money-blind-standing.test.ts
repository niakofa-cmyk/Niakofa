import { readFileSync } from "node:fs";

const requestsRoute = readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");
const stripeRoute = readFileSync(new URL("../routes/stripe.ts", import.meta.url), "utf8");

// §11 item 6 (money-blind standing verification): standing is conduct-based
// only — no contribution, repayment, or fund history may touch trust_score,
// eligibility, priority, or standing (free mutual-aid design §3/§11.6).
// Verification at 0b777136 found exactly two money→standing writes left in
// the codebase, both on the legacy pledge-repayment paths: the self-service
// pledge-repay route granted +5 trust on full repayment and +2 on
// reinstatement from defaulted, and the Stripe webhook granted +2 trust
// when a repayment completed a pledge. Both are removed: a repayment moves
// money only. The remaining trust_score writes in these files are
// conduct-based (help completion, star ratings, admin ban/suspend) and
// stay. This contract pins the removal so a repayment can never buy
// standing again.
describe("money-blind standing contract (§11 item 6)", () => {
  it("pledge-repay route grants no trust boost for repayment", () => {
    expect(requestsRoute).not.toContain("Reward repayment with a visible trust-score boost");
    expect(requestsRoute).not.toContain("+ 5)`");
    expect(requestsRoute).not.toContain("priorPledgeStatus");
    expect(requestsRoute).toContain("Money-blind standing (§11 item 6)");
  });

  it("pledge-repay route still records the repayment itself", () => {
    expect(requestsRoute).toContain('type: "pledge_repayment"');
    expect(requestsRoute).toContain('entry_type: "pledge_repayment"');
    expect(requestsRoute).toContain('"pledge-repay: self-service repayment recorded"');
  });

  it("stripe webhook grants no trust boost for a pledge repayment", () => {
    expect(stripeRoute).not.toContain("trust_score +2 for voluntary pledge repayment");
    expect(stripeRoute).not.toContain("Requester reputation boost");
    expect(stripeRoute).not.toContain("pledgeCompleted");
    expect(stripeRoute).toContain("Money-blind standing (§11 item 6)");
  });

  it("stripe webhook still records the repayment itself", () => {
    expect(stripeRoute).toContain('entry_type: "pledge_repayment"');
    expect(stripeRoute).toContain('type: "pledge_sent"');
  });

  it("the only trust_score writes left in requests.ts are conduct-based", () => {
    // +1 per completed help (participation) and the star-rating adjustment.
    expect(requestsRoute).toContain("Trust-score participation bump: +1 per completed job");
    expect(requestsRoute).toContain("Trust-score adjustment from star rating");
    const writes = requestsRoute.match(/trust_score: sql/g) ?? [];
    expect(writes.length).toBe(2);
  });

  it("stripe.ts writes trust_score nowhere (money webhooks never touch standing)", () => {
    expect(stripeRoute).not.toMatch(/trust_score: sql/);
    expect(stripeRoute).not.toMatch(/trust_score:/);
  });
});
