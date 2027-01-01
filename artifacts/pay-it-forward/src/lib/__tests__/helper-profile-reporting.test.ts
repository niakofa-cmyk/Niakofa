import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Pre-pilot hardening §3 verify-first (audit-lane correction
// 2027-01-01): the helper profile's Report button was a false success —
// it showed a "Report submitted" toast without filing anything. The
// profile now opens the shared ReportModal with the helper as its user
// target (POST /reports validates the target server-side), offered
// only to a signed-in viewer looking at someone else's profile.
const profile = readFileSync(
  new URL("../../pages/helper-profile.tsx", import.meta.url),
  "utf8",
);
const modal = readFileSync(
  new URL("../../components/ReportModal.tsx", import.meta.url),
  "utf8",
);

describe("helper profile reporting (hardening §3 verify-first)", () => {
  it("offers Report to signed-in viewers of another helper's profile", () => {
    expect(profile).toContain('data-testid="button-report-helper"');
    expect(profile).toContain("currentUser && currentUser.id !== helperId && (");
    expect(profile).toContain("onClick={() => setShowReport(true)}");
  });

  it("opens the report modal with the helper as its only target", () => {
    expect(profile).toContain("reportedUserId={helperId}");
    expect(profile).toContain("reportedName={helper.name}");
    expect(profile).toContain("showReport && currentUser && currentUser.id !== helperId");
  });

  it("never claims success without filing a report", () => {
    expect(profile).not.toContain("Report submitted");
    expect(profile).not.toContain("Our moderation team will review this profile.");
  });

  it("gives user reports their own duplicate-report message", () => {
    expect(modal).toContain('"You have already reported this user"');
    // The request and Moment duplicate messages stay for their targets.
    expect(modal).toContain('"You have already reported this request"');
    expect(modal).toContain('"This Moment has already been reported"');
  });
});
