import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const poolPath = new URL("../routes/pool.ts", import.meta.url);

// Community-scoped pool reads (balance, spendable reserve, fees, sponsor
// count, ledger activity for the caller's assigned community) are member
// financial data. They mounted requireAuth only, so a pending/denied
// account assigned to a community could read them while awaiting (or after
// losing) approval. Contributing stays open: anonymous public donate
// already lets anyone fund the pool.
describe("pool member-read approved-account guard", () => {
  it("requires an approved account for my-stats and my-ledger", async () => {
    const src = await fs.readFile(poolPath, "utf8");
    expect(src).toMatch(
      /router\.get\("\/pool\/my-stats", requireAuth, requireApproved,/,
    );
    expect(src).toMatch(
      /router\.get\("\/pool\/my-ledger", requireAuth, requireApproved,/,
    );
  });

  it("keeps contributing open", async () => {
    const src = await fs.readFile(poolPath, "utf8");
    expect(src).toMatch(
      /router\.post\("\/pool\/contribute", requireAuth, paymentLimiter,/,
    );
  });
});
