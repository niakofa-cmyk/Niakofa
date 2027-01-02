import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const fundingPath = new URL("../routes/civic-funding.ts", import.meta.url);
const civicPath = new URL("../routes/civic.ts", import.meta.url);
const portalPath = new URL(
  "../../../pay-it-forward/src/pages/civic-portal.tsx",
  import.meta.url,
);
const adminPath = new URL(
  "../../../pay-it-forward/src/pages/admin.tsx",
  import.meta.url,
);

// §11 item (5) remainder, slice 2: sponsor reframing language truthfulness.
// Sponsors were generalized beyond government (11c: government / business /
// faith / individual entity types share the government_sponsors table), and
// the sponsor gates accept ANY approved sponsor record — so API errors and
// portal/admin copy must not tell a business or faith sponsor they need a
// "government sponsor account". Allocations are cost-underwriting
// commitments under the free mutual-aid model: sponsor money reserves
// confirmed receipts toward a request's documented costs of helping and
// never pays a helper, so API language says "commitment", not the old
// paid-model "public funding approval" / bare "allocation". Internal names
// (table, route paths, response field names) stay unchanged.
describe("sponsor reframing language (§11 item 5, slice 2)", () => {
  it("civic-funding errors never demand a government sponsor account", async () => {
    const src = await fs.readFile(fundingPath, "utf8");
    expect(src).not.toContain("government sponsor account is required");
    expect(src).toContain("An approved sponsor account is required.");
    // The one genuinely government-only rule keeps its accurate wording.
    expect(src).toContain(
      "Appropriation reference is required for government sponsors",
    );
  });

  it("civic errors never demand a government sponsor account", async () => {
    const src = await fs.readFile(civicPath, "utf8");
    expect(src).not.toContain("approved government sponsor account");
    expect(src).toContain("You must have an approved sponsor account");
  });

  it("allocation API language speaks of cost-underwriting commitments", async () => {
    const src = await fs.readFile(fundingPath, "utf8");
    expect(src).not.toContain("public funding approval");
    expect(src).not.toContain("Allocation amount must be positive");
    expect(src).not.toContain("Allocation exceeds confirmed");
    expect(src).toContain("Commitment amount must be positive");
    expect(src).toContain("Commitment exceeds confirmed, available receipts.");
    expect(src).toContain(
      "Only open or claimed community requests can receive a new cost-underwriting commitment.",
    );
    expect(src).toContain(
      "This sponsor already has a cost-underwriting commitment for that request.",
    );
  });

  it("portal frames the report in free-model terms", async () => {
    const src = await fs.readFile(portalPath, "utf8");
    expect(src).not.toContain("government sponsor status");
    expect(src).not.toContain("Apply as a Government Sponsor");
    expect(src).toContain("Apply as a Sponsor");
    // Legacy paid-model figures are labeled as legacy, never presented as
    // the current model; completed allocations read as costs committed.
    expect(src).not.toContain('{ label: "Helper transfers",');
    expect(src).not.toContain('{ label: "Bank payouts confirmed",');
    expect(src).not.toContain('{ label: "Completed service value",');
    expect(src).toContain('{ label: "Legacy helper transfers",');
    expect(src).toContain('{ label: "Legacy bank payouts confirmed",');
    expect(src).toContain('{ label: "Completed helps — costs committed",');
  });

  it("admin sponsor queue is not labeled government-only", async () => {
    const src = await fs.readFile(adminPath, "utf8");
    expect(src).not.toContain("Gov Sponsor Applications");
    expect(src).not.toContain("Gov sponsor ${status}");
    expect(src).not.toContain("approved government sponsors");
    expect(src).toContain("Sponsor Applications");
    expect(src).toContain("approved sponsors across all counties");
  });
});
