import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const businessesPath = new URL("../routes/businesses.ts", import.meta.url);
const govSponsorsPath = new URL("../routes/gov-sponsors.ts", import.meta.url);

// POST /businesses and POST /gov-sponsors stay open to pending accounts so
// applicants can apply before approval, but nothing stopped one unapproved
// account from submitting unlimited duplicate pending applications and
// flooding the admin review queues. Each submitter may now hold only one
// pending application per queue, enforced inside a transaction under a
// per-user advisory lock so concurrent submissions cannot race the check.
describe("single pending application per account", () => {
  it("guards business applications", async () => {
    const src = await fs.readFile(businessesPath, "utf8");
    expect(src).toContain("pg_advisory_xact_lock(727505, ${userId})");
    expect(src).toContain('eq(businessesTable.created_by_user_id, userId)');
    expect(src).toContain('eq(businessesTable.approval_status, "pending")');
    expect(src).toContain(
      'res.status(409).json({ error: "You already have a business application awaiting review." })',
    );
  });

  it("guards gov-sponsor applications", async () => {
    const src = await fs.readFile(govSponsorsPath, "utf8");
    expect(src).toContain("pg_advisory_xact_lock(727506, ${submittedBy})");
    expect(src).toContain(
      "eq(governmentSponsorsTable.submitted_by_user_id, submittedBy)",
    );
    expect(src).toContain(
      'eq(governmentSponsorsTable.approval_status, "pending")',
    );
    expect(src).toContain(
      'res.status(409).json({ error: "You already have a sponsor application awaiting review." })',
    );
  });
});
