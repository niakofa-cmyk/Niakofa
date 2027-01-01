import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";

/**
 * §11 item 2.5 steward review surfaces: request reports get a dedicated
 * admin queue, the way Exchange and Griot reports already have one.
 * Before this, a steward reviewing a request report in the generic
 * /reports list saw only the report text — not the request's title,
 * lifecycle status, moderation state, or how many independent reports
 * were open against it — even though the review decision itself holds
 * or removes the request (see request-report-escalation).
 *
 * GET /reports/requests is admin-only, carries the request + requester
 * context and the open-report count on every row, keeps a report visible
 * even if its request row is gone (leftJoin), and is registered before
 * /reports/:id so Express cannot swallow "requests" as an id.
 */
describe("request report steward queue (§11 item 2.5)", () => {
  it("serves an admin-only request-report queue enriched with request context", async () => {
    const routes = await fs.readFile(new URL("../routes/reports.ts", import.meta.url), "utf8");

    const queueStart = routes.indexOf('router.get("/reports/requests"');
    expect(queueStart).toBeGreaterThan(-1);
    // Registered before the :id route, or it is unreachable.
    expect(queueStart).toBeLessThan(routes.indexOf('router.get("/reports/:id"'));
    const queue = routes.slice(queueStart, routes.indexOf('router.get("/reports/:id"'));

    expect(queue).toContain("requireAuth, requireAdmin(), adminLimiter");
    expect(queue).toContain("isNotNull(reportsTable.reported_request_id)");

    // The request context a steward needs to judge the report.
    expect(queue).toContain("request_title: requestsTable.title");
    expect(queue).toContain("request_status: requestsTable.status");
    expect(queue).toContain("request_moderation_status: requestsTable.moderation_status");
    expect(queue).toContain("requester_name: requesterUsersTable.name");
    expect(queue).toContain("reporter_name: usersTable.name");

    // Independent open reports against the same request are counted.
    expect(queue).toContain("open_report_count: sql<number>`(");
    expect(queue).toContain("open_report.reported_request_id = ${reportsTable.reported_request_id}");
    expect(queue).toContain("open_report.status IN ('pending', 'under_review')");

    // A deleted request must not silently drop its report from the queue.
    expect(queue).toContain(".leftJoin(requestsTable, eq(reportsTable.reported_request_id, requestsTable.id))");

    // Open means pending + held: a report held under_review must stay in
    // the default steward queue after Hold + reload, not vanish from it.
    expect(queue).toContain('status === "open"');
    expect(queue).toContain('inArray(reportsTable.status, ["pending", "under_review"])');

    // The queue reuses the shared report status vocabulary.
    expect(queue).toContain('"pending", "under_review", "resolved_dismissed", "resolved_warned", "resolved_banned"');
  });
});
