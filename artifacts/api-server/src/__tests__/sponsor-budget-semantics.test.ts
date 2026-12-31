import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const fundingPath = new URL("../routes/civic-funding.ts", import.meta.url);
const schemaPath = new URL(
  "../../../../lib/db/src/schema/government-funding.ts",
  import.meta.url,
);
const migrationPath = new URL(
  "../../../../lib/db/migrations/0218_sponsor_budget_reference_optional.sql",
  import.meta.url,
);
const portalPath = new URL(
  "../../../pay-it-forward/src/pages/civic-portal.tsx",
  import.meta.url,
);

// Sponsor generalization 11(c) slice 2: non-government budget semantics.
// A business / faith / individual sponsor has no appropriation, so the
// reference is optional for them and the budget name carries the
// campaign/purpose. Government budgets keep the reference requirement —
// it documents public spending authority. No money logic changes: receipts,
// allocations, and the cash-backed gate are untouched.
describe("sponsor budget semantics (11c slice 2)", () => {
  it("migration drops the NOT NULL on appropriation_reference only", async () => {
    const sql = await fs.readFile(migrationPath, "utf8");
    expect(sql).toContain(
      'ALTER TABLE "government_budgets"',
    );
    expect(sql).toContain(
      'ALTER COLUMN "appropriation_reference" DROP NOT NULL',
    );
    expect(sql).not.toContain("DROP TABLE");
    expect(sql).not.toContain("authorized_amount");
  });

  it("schema marks appropriation_reference nullable", async () => {
    const src = await fs.readFile(schemaPath, "utf8");
    expect(src).toContain('appropriation_reference: text("appropriation_reference")');
    expect(src).not.toContain(
      'appropriation_reference: text("appropriation_reference").notNull()',
    );
  });

  it("budget creation requires a reference only for government sponsors", async () => {
    const src = await fs.readFile(fundingPath, "utf8");
    expect(src).toContain("entity_type: governmentSponsorsTable.entity_type");
    expect(src).toContain('sponsor.entity_type === "government"');
    expect(src).toContain("Appropriation reference is required for government sponsors");
    // Absent reference is stored as null, never as an empty string.
    expect(src).toContain("appropriation_reference: reference || null");
  });

  it("portal only requires the reference for government sponsors", async () => {
    const src = await fs.readFile(portalPath, "utf8");
    expect(src).toContain('sponsor.entity_type === "government"');
    expect(src).toContain("Reference (optional)");
    expect(src).toContain("appropriation_reference: string | null");
    // A reference-less budget renders no empty Reference line.
    expect(src).toContain("budget.appropriation_reference && (");
  });
});
