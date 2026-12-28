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

  it("caps the completion invoice at the sponsor's estimate", async () => {
    const civic = await fs.readFile(civicPath, "utf8");
    expect(civic).toMatch(/isCivicFinalCostWithinEstimate\(final_cost, claimedNeed\.estimated_cost\)/);
    expect(civic).toMatch(/overEstimate/);
  });
});
