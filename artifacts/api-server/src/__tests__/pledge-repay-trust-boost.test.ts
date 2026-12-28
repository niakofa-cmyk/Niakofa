import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const requestsPath = new URL("../routes/requests.ts", import.meta.url);

// The +2 trust boost is for reinstating a defaulted pledge, but the route
// granted it on every partial repayment that left the pledge "active" —
// including pledges that were already active. Splitting one repayment into
// many tiny payments therefore farmed trust_score +2 at a time to the cap.
describe("pledge repayment trust boost", () => {
  it("captures the prior pledge status under lock inside the transaction", async () => {
    const src = await fs.readFile(requestsPath, "utf8");
    expect(src).toMatch(/lockedPriorPledgeStatus/);
    expect(src).toMatch(/\.for\("update"\)/);
    expect(src).toMatch(/priorPledgeStatus = txResult\.priorPledgeStatus/);
  });

  it("grants the partial boost only on defaulted-to-active reinstatement", async () => {
    const src = await fs.readFile(requestsPath, "utf8");
    expect(src).toMatch(
      /else if \(priorPledgeStatus === "defaulted" && updated\.pledge_status === "active"\)/,
    );
    expect(src).not.toMatch(/else if \(updated\.pledge_status === "active"\)/);
  });
});
