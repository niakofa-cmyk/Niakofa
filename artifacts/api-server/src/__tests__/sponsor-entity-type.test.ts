import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const sponsorsPath = new URL("../routes/gov-sponsors.ts", import.meta.url);
const schemaPath = new URL(
  "../../../../lib/db/src/schema/government-sponsors.ts",
  import.meta.url,
);
const migrationPath = new URL(
  "../../../../lib/db/migrations/0217_sponsor_entity_type.sql",
  import.meta.url,
);
const applyPagePath = new URL(
  "../../../pay-it-forward/src/pages/gov-sponsor-apply.tsx",
  import.meta.url,
);

// Sponsor generalization 11(c) slice 1 (expand): sponsor records carry an
// entity_type — government | business | faith | individual — so the anchor
// model (local businesses, faith groups, individual patrons) can hold a
// sponsor identity instead of being forced through a government-only
// application. Existing rows default to 'government'. Budgets/receipts/
// allocations are untouched in this slice; no money logic may change here.
describe("sponsor entity_type generalization (11c slice 1)", () => {
  it("migration adds entity_type defaulting to government with a check", async () => {
    const sql = await fs.readFile(migrationPath, "utf8");
    expect(sql).toContain('"entity_type" text NOT NULL DEFAULT \'government\'');
    for (const t of ["government", "business", "faith", "individual"]) {
      expect(sql).toContain(`'${t}'`);
    }
  });

  it("schema exposes the column and the type list", async () => {
    const src = await fs.readFile(schemaPath, "utf8");
    expect(src).toContain('entity_type: text("entity_type")');
    expect(src).toContain("SPONSOR_ENTITY_TYPES");
    for (const t of ["government", "business", "faith", "individual"]) {
      expect(src).toContain(`"${t}"`);
    }
  });

  it("application body validates entity_type as the enum, default government", async () => {
    const src = await fs.readFile(sponsorsPath, "utf8");
    expect(src).toMatch(/entity_type: z\s*\n?\s*\.enum\(\["government", "business", "faith", "individual"\]\)/);
    expect(src).toContain('.default("government")');
    expect(src).toContain("entity_type,");
    // Admin review queue can see the type it is approving.
    expect(src).toContain("entity_type: governmentSponsorsTable.entity_type");
  });

  it("apply page offers all four sponsor types", async () => {
    const src = await fs.readFile(applyPagePath, "utf8");
    for (const t of ["government", "business", "faith", "individual"]) {
      expect(src).toContain(`"${t}"`);
    }
    expect(src).toContain("ENTITY_TYPE_LABELS");
  });

  it("apply page no longer promises public naming without permission", async () => {
    const src = await fs.readFile(applyPagePath, "utf8");
    expect(src).not.toContain("listed\n            publicly in the pool transparency ledger");
    expect(src).not.toContain("Approved sponsors are named");
    expect(src).toContain("only with their permission");
  });
});
