import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §11 build order (2.5) safety & steward
// operations: reporting basics. The report API has always accepted a
// request target and the steward queue reviews it, but no surface
// offered it — a suspicious or unsafe help request could not be flagged
// from the request detail page where a neighbor encounters it. The
// request detail page now offers "Report this request" to every
// signed-in viewer except the requester (the server also rejects
// self-reports and duplicates).
const detail = readFileSync(
  new URL("../../pages/request-detail.tsx", import.meta.url),
  "utf8",
);
const modal = readFileSync(
  new URL("../../components/ReportModal.tsx", import.meta.url),
  "utf8",
);

describe("request reporting (§11 item 2.5)", () => {
  it("offers Report this request to signed-in non-requesters", () => {
    expect(detail).toContain('data-testid="button-report-request"');
    expect(detail).toContain('{tx(k("Report this request"))}');
    expect(detail).toContain("currentUser && !isRequester && (");
  });

  it("opens the report modal with the request as its only target", () => {
    expect(detail).toContain("reportedRequestId={requestId}");
    expect(detail).toContain("reportedName={request.title}");
    expect(detail).toContain("showReport && currentUser && !isRequester");
  });

  it("gives request reports their own duplicate-report message", () => {
    expect(modal).toContain('"You have already reported this request"');
    // The Moment-specific duplicate message stays for Moment reports.
    expect(modal).toContain('"This Moment has already been reported"');
  });
});
