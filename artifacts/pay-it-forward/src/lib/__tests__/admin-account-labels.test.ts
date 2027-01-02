import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Account labels slice B (owner-approved spec 2027-01-02): admin-panel
// label management. The panel is the execution path for label changes —
// grant/revoke steward per pool, record verifications, view role
// history — and the Anchor Sponsor threshold lives in the Configure
// area (Settings tab). Helper/sponsor are earned and never grantable;
// revocation is two-step and the history is kept, never deleted.
const component = readFileSync(
  new URL("../../components/AdminAccountLabels.tsx", import.meta.url),
  "utf8",
);
const admin = readFileSync(new URL("../../pages/admin.tsx", import.meta.url), "utf8");

describe("admin account label management (spec 2027-01-02 slice B)", () => {
  it("renders the label manager in the Users tab and the anchor threshold in Settings (Configure)", () => {
    expect(admin).toContain("AdminAccountLabels");
    expect(admin).toContain("AdminAnchorThreshold");
    const usersTab = admin.slice(
      admin.indexOf('activeTab === "users"'),
      admin.indexOf('activeTab === "reports"'),
    );
    expect(usersTab).toContain("<AdminAccountLabels />");
    const settingsTab = admin.slice(
      admin.indexOf("function SettingsTab"),
      admin.indexOf("function SystemTab"),
    );
    expect(settingsTab).toContain("<AdminAnchorThreshold />");
  });

  it("wires lookup, grant, revoke, and verification to the admin label endpoints", () => {
    expect(component).toContain("/labels`");
    expect(component).toContain("/roles`");
    expect(component).toContain("/revoke`");
    expect(component).toContain("/verification`");
    expect(component).toContain("/api/admin/anchor-settings");
    expect(component).toContain('method: "POST"');
    expect(component).toContain('method: "PUT"');
    expect(component).toContain('method: "PATCH"');
    expect(component).toContain("anchor_threshold_cents");
  });

  it("offers only the grantable roles — steward per pool and vendor; helper/sponsor stay earned", () => {
    expect(component).toContain("Steward (per pool)");
    expect(component).toContain("Vendor");
    expect(component).toContain("neither can be granted here");
    expect(component).not.toContain('value="helper"');
    expect(component).not.toContain('value="sponsor"');
    // Steward requires a pool id before the Grant button enables.
    expect(component).toContain("Community pool ID");
    expect(component).toContain('grantRole === "steward"');
  });

  it("keeps the audit trail visible and makes revoke a two-step action", () => {
    expect(component).toContain("Role history — kept, never deleted");
    expect(component).toContain("role_history");
    expect(component).toContain("setArmedRevokeId(row.id)");
    expect(component).toContain("Confirm Revoke");
    expect(component).toContain("already_granted");
  });

  it("states the verification boundary: existence checked, never tax status", () => {
    expect(component).toContain("never asserts 501(c)(3)");
    expect(component).toContain("tax deductibility");
    // Anchor copy: the threshold sets the bar, it never confers the marker.
    expect(component).toContain("prospects and pledges never count");
    expect(component).toContain("it never grants the marker to anyone");
  });

  it("uses the app's own token handling for every call", () => {
    expect(component).toContain("getToken()");
    expect(component).toContain("Authorization: `Bearer ${tok}`");
  });
});
