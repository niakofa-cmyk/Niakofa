import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §11 build order (2.5) safety & steward
// operations: steward review surfaces. Exchange reports already had a
// dedicated admin section fed by an enriched queue; request reports —
// whose review holds or removes the request itself — were only visible
// in the generic report list with no request context. The admin Reports
// tab now has a "Request Safety" section fed by GET /reports/requests,
// showing the request's title, lifecycle + moderation state, and the
// open-report count, with the same four review decisions whose effects
// the section states plainly (pre-claim only; claimed/completed are
// never changed automatically).
const admin = readFileSync(
  new URL("../../pages/admin.tsx", import.meta.url),
  "utf8",
);

describe("request report steward surface (§11 item 2.5)", () => {
  it("adds a Request Safety section to the admin Reports tab", () => {
    expect(admin).toContain('{ key: "requests",     label: "Request Safety", icon: HandHeart }');
    expect(admin).toContain('{section === "requests"    && <RequestReportsSection authed={authed} refreshTick={refreshTick} />}');
  });

  it("loads the dedicated request-report queue", () => {
    expect(admin).toContain("function RequestReportsSection");
    expect(admin).toContain("`${BASE}/api/reports/requests${status}`");
    expect(admin).toContain("request_title?: string | null");
    expect(admin).toContain("request_moderation_status?: string | null");
    expect(admin).toContain("open_report_count?: number | null");
    expect(admin).toContain("Open reports: {report.open_report_count ?? 0}");
  });

  it("keeps held reports in the open queue", () => {
    const section = admin.slice(
      admin.indexOf("function RequestReportsSection"),
      admin.indexOf("function RequestReportsSection") + 4000,
    );
    expect(section).toContain('statusFilter === "open" ? "?status=open"');
    expect(section).not.toContain('"?status=pending"');
    expect(section).toContain("await load();");
  });

  it("states the review effects truthfully and offers the four decisions", () => {
    expect(admin).toContain("Claimed or completed requests are never held or cancelled by a report review.");
    expect(admin).toContain('decide(report, "under_review")');
    expect(admin).toContain('decide(report, "resolved_dismissed")');
    expect(admin).toContain('decide(report, "resolved_warned")');
    expect(admin).toContain('decide(report, "resolved_banned")');
    expect(admin).toContain("`${BASE}/api/reports/${report.id}/review`");
  });
});
