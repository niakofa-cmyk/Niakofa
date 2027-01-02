import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const fundingPath = new URL("../routes/civic-funding.ts", import.meta.url);
const schemaPath = new URL(
  "../../../../lib/db/src/schema/government-funding.ts",
  import.meta.url,
);
const migrationPath = new URL(
  "../../../../lib/db/migrations/0220_sponsor_budget_category.sql",
  import.meta.url,
);
const portalPath = new URL(
  "../../../pay-it-forward/src/pages/civic-portal.tsx",
  import.meta.url,
);

// Sponsor generalization 11(e): sponsor-a-category budgets. A budget may
// carry one optional help-category restriction (null = any category).
// Allocation creation rejects requests outside the budget's category —
// category and jurisdiction are independent filters — and settlement is
// untouched because it draws only from allocations created under the
// guard, so category money stays ring-fenced end-to-end. No money logic
// changes: receipts, the cash-backed gate, and amounts are untouched.
describe("sponsor category budgets (11e)", () => {
  it("migration adds a nullable category column and nothing else", async () => {
    const sql = await fs.readFile(migrationPath, "utf8");
    expect(sql).toContain('ALTER TABLE "government_budgets"');
    expect(sql).toContain('ADD COLUMN "category" text');
    expect(sql).not.toContain("DROP TABLE");
    expect(sql).not.toContain("authorized_amount");
    expect(sql).not.toContain("NOT NULL");
  });

  it("schema carries the optional category on budgets", async () => {
    const src = await fs.readFile(schemaPath, "utf8");
    expect(src).toContain('category: text("category")');
    expect(src).not.toContain('category: text("category").notNull()');
  });

  it("budget creation validates the category against the help taxonomy", async () => {
    const src = await fs.readFile(fundingPath, "utf8");
    expect(src).toContain('from "@workspace/trust-tiers"');
    expect(src).toContain("HELP_CATEGORIES");
    expect(src).toContain("or omitted so the budget funds any category");
    // Absent category is stored as null (any category), never "".
    expect(src).toContain("category: categoryInput || null");
  });

  it("allocation creation rejects requests outside the budget category", async () => {
    const src = await fs.readFile(fundingPath, "utf8");
    expect(src).toContain("budget.category != null && lockedRequest.category !== budget.category");
    expect(src).toContain("This budget only funds");
    expect(src).toContain("HELP_CATEGORY_LABELS");
    // The allocation response surfaces the budget's restriction.
    expect(src).toContain("budget_category: budget.category");
  });

  it("budget reads and the funding report surface category data", async () => {
    const src = await fs.readFile(fundingPath, "utf8");
    expect(src).toContain("category: governmentBudgetsTable.category");
    expect(src).toContain("category_totals");
    expect(src).toContain("allocation.request_category");
  });

  it("portal offers the category restriction and filters commitment requests", async () => {
    const src = await fs.readFile(portalPath, "utf8");
    expect(src).toContain("category: string | null");
    expect(src).toContain('data-testid="select-budget-category"');
    expect(src).toContain("Any category");
    // §11 item 5 slice 1 reframed the label to cost-underwriting language.
    expect(src).toContain("Underwrites only:");
    expect(src).toContain("request.category === allocationBudget.category");
    expect(src).toContain("category_totals");
  });
});
