import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const businessesPath = new URL("../routes/businesses.ts", import.meta.url);
const govSponsorsPath = new URL("../routes/gov-sponsors.ts", import.meta.url);

// POST /businesses and POST /gov-sponsors stay open to pending accounts so
// applicants can apply before approval, but denial flips approval_status
// without suspending, so requireAuth alone let a denied account keep
// submitting applications into the admin queues (and, for businesses, flip
// its account_type). Both submissions now bar denied accounts explicitly,
// before any insert, while pending/approved applicants are unaffected.
describe("denied-account application guard", () => {
  it("bars denied accounts from business applications before insert", async () => {
    const src = await fs.readFile(businessesPath, "utf8");
    const guard = src.indexOf('applicant.approval_status === "denied"');
    const insert = src.indexOf(".insert(businessesTable)");
    expect(guard).toBeGreaterThan(-1);
    expect(insert).toBeGreaterThan(guard);
    expect(src).toContain(
      'res.status(403).json({ error: "Your account is not approved to submit a business application." })',
    );
    // Submission stays open to pending accounts: no requireApproved mount.
    expect(src).toMatch(/router\.post\("\/businesses", requireAuth, generalApiLimiter,/);
  });

  it("bars denied accounts from gov-sponsor applications before insert", async () => {
    const src = await fs.readFile(govSponsorsPath, "utf8");
    const guard = src.indexOf('applicant.approval_status === "denied"');
    const insert = src.indexOf(".insert(governmentSponsorsTable)");
    expect(guard).toBeGreaterThan(-1);
    expect(insert).toBeGreaterThan(guard);
    expect(src).toContain(
      'res.status(403).json({ error: "Your account is not approved to submit a sponsor application." })',
    );
    expect(src).toMatch(/router\.post\("\/gov-sponsors", requireAuth, generalApiLimiter,/);
  });
});
