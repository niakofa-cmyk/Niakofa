import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

const component = readFileSync(
  new URL("../../components/AccountLabels.tsx", import.meta.url),
  "utf8",
);
const helperProfile = readFileSync(
  new URL("../../pages/helper-profile.tsx", import.meta.url),
  "utf8",
);
const profile = readFileSync(new URL("../../pages/profile.tsx", import.meta.url), "utf8");

// Account labels slice A (spec 2027-01-02): profile display. Display
// hierarchy is identity first, then roles, then honors — the account
// KIND is a plain-text line for organizations exactly as for
// individuals and is never rendered as a badge; roles and earned
// markers are badges; "Admin" is never a public label.
describe("account labels display (spec 2027-01-02 slice A)", () => {
  it("names every kind, with member as the individual line", () => {
    expect(component).toContain('member: "Community member"');
    expect(component).toContain('business: "Business"');
    expect(component).toContain('charity: "Charity"');
    expect(component).toContain('church: "Church"');
  });

  it("renders the kind as a plain-text line, separate from the badges", () => {
    expect(component).toContain('data-testid="account-kind-line"');
    const kindLine = component.slice(
      component.indexOf("export function AccountKindLine"),
      component.indexOf("export function AccountLabelBadges"),
    );
    // No badge chrome inside the kind line — it is text, not a pill.
    expect(kindLine).not.toContain("rounded-full");
    expect(kindLine).toContain("accountKindLabel(labels.kind)");
  });

  it("badges roles and earned markers, with staff as Niakofa Team — never Admin", () => {
    expect(component).toContain('helper: { label: "Helper"');
    expect(component).toContain('steward: { label: "Steward"');
    expect(component).toContain('sponsor: { label: "Sponsor"');
    expect(component).toContain('vendor: { label: "Vendor"');
    expect(component).toContain('verified: { label: "Verified"');
    expect(component).toContain('anchor_sponsor: { label: "Anchor Sponsor"');
    expect(component).toContain('niakofa_team: { label: "Niakofa Team"');
    expect(component).not.toContain('label: "Admin"');
  });

  it("renders on the public helper profile from the server labels", () => {
    expect(helperProfile).toContain('from "@/components/AccountLabels"');
    expect(helperProfile).toContain("<AccountKindLine labels={helper.account_labels}");
    expect(helperProfile).toContain("<AccountLabelBadges labels={helper.account_labels}");
    expect(helperProfile).toContain("account_labels?: AccountLabelsData");
  });

  it("renders on the owner's own profile from the session payload labels", () => {
    expect(profile).toContain('from "@/components/AccountLabels"');
    expect(profile).toContain("account_labels?: AccountLabelsData");
    expect(profile).toContain("<AccountKindLine labels=");
    expect(profile).toContain("<AccountLabelBadges labels=");
  });
});
