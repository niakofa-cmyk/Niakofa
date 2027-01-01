import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

/**
 * §11 item 2.5 reporting basics: a report against a help request must
 * target a real request the reporter does not own, and a second report
 * from the same reporter on the same request is a 409 — mirroring the
 * Moment rules that already existed in POST /reports. Before this, the
 * request target was inserted unchecked, so reports against deleted or
 * never-existent requests (and duplicates) sat in the steward queue
 * unactionable.
 */
describe("request report target validation (§11 item 2.5)", () => {
  it("validates the request target before inserting the report", async () => {
    const routes = await fs.readFile(new URL("../routes/reports.ts", import.meta.url), "utf8");
    const post = routes.slice(
      routes.indexOf('router.post("/reports"'),
      routes.indexOf('router.get("/reports"'),
    );
    expect(post).toContain("if (reported_request_id) {");
    expect(post).toContain("requestsTable.requester_id");
    expect(post).toContain('return res.status(404).json({ error: "Request not found." })');
    expect(post).toContain('return res.status(400).json({ error: "Cannot report your own request." })');
    expect(post).toContain("eq(reportsTable.reported_request_id, reported_request_id)");
    expect(post).toContain('return res.status(409).json({ error: "You have already reported this request." })');
    // The target checks run before the insert.
    expect(post.indexOf("if (reported_request_id) {")).toBeLessThan(post.indexOf(".insert(reportsTable)"));
  });
});
