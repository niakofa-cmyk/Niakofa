import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const civicPath = new URL("../routes/civic.ts", import.meta.url);

// Claiming/completing a civic need is the civic counterpart of claiming and
// completing a help request: it takes on paid work and generates a NET30
// invoice to the sponsor. Those routes mounted requireAuth only, so a
// pending/denied account could claim and invoice, the posting sponsor could
// claim their own need, and final_cost could exceed the authorized estimate
// up to the $100,000 absolute cap.
describe("civic need claim/complete guards", () => {
  it("requires an approved account to claim or complete a civic need", async () => {
    const civic = await fs.readFile(civicPath, "utf8");
    expect(civic).toMatch(
      /router\.patch\("\/civic\/needs\/:id\/claim", requireAuth, requireApproved,/,
    );
    expect(civic).toMatch(
      /router\.patch\("\/civic\/needs\/:id\/complete", requireAuth, requireApproved,/,
    );
  });

  it("rejects the posting sponsor claiming their own need", async () => {
    const civic = await fs.readFile(civicPath, "utf8");
    expect(civic).toMatch(/target\.posted_by_user_id === userId/);
    expect(civic).toMatch(/You cannot claim a civic need you posted/);
  });

  it("bars a blocked pair from claiming, before the claim is recorded", async () => {
    const civic = await fs.readFile(civicPath, "utf8");
    const claim = civic.slice(
      civic.indexOf('router.patch("/civic/needs/:id/claim"'),
      civic.indexOf("notifySponsorOfClaim(claimed.id"),
    );
    // Checked against both the poster and the sponsor account that gets
    // the claim alert naming the claimer; generic error, and the guard
    // runs before the atomic claim update.
    expect(claim).toContain("isBlockedBetween(userId, target.posted_by_user_id)");
    expect(claim).toContain("isBlockedBetween(userId, target.submitted_by_user_id)");
    expect(claim).toContain("This civic need is not available.");
    expect(claim.indexOf("isBlockedBetween")).toBeLessThan(
      claim.indexOf('.set({ status: "claimed"'),
    );
  });

  it("caps the completion invoice at the sponsor's estimate", async () => {
    const civic = await fs.readFile(civicPath, "utf8");
    expect(civic).toMatch(/isCivicFinalCostWithinEstimate\(final_cost, claimedNeed\.estimated_cost\)/);
    expect(civic).toMatch(/overEstimate/);
  });
});
