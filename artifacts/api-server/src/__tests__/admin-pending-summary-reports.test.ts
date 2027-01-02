import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

const analyticsPath = new URL("../routes/admin-analytics.ts", import.meta.url);

// Admin settings consolidation (owner-adopted 2027-01-02 10:24 CT), item
// pulled into the hardening remainder: GET /admin/pending-summary fed the
// admin banner's pending_reports from a hardcoded `SELECT 0` placeholder,
// so the banner (and total_action_items) always read zero pending reports
// no matter how many community reports awaited review. The count is now
// the real pending count from the reports table, in the same drizzle
// style as the sibling account/helper counts in the same handler.
describe("admin pending-summary pending_reports (real count)", () => {
  it("never answers pending reports from a hardcoded SELECT 0", async () => {
    const src = await fs.readFile(analyticsPath, "utf8");
    expect(src).not.toContain("SELECT 0::int AS count");
  });

  it("counts pending reports from the reports table", async () => {
    const src = await fs.readFile(analyticsPath, "utf8");
    const handlerAt = src.indexOf('"/admin/pending-summary"');
    expect(handlerAt).toBeGreaterThan(-1);
    const handler = src.slice(handlerAt, handlerAt + 3000);
    expect(handler).toContain(".from(reportsTable)");
    expect(handler).toContain('eq(reportsTable.status, "pending")');
    expect(handler).toContain("pending_reports: pending_reports_count");
    expect(handler).toContain("pending_reports_count = reports[0]?.count ?? 0");
  });
});
