import { readFileSync } from "node:fs";
import {
  validateRoleGrantInput,
  validateVerificationInput,
} from "../lib/account-label-admin";
import {
  parseAnchorThresholdCents,
  validateAnchorThresholdInput,
  ANCHOR_THRESHOLD_SETTING_KEY,
} from "../lib/anchor-threshold";
import {
  ANCHOR_THRESHOLD_CENTS,
  computeSponsorAnchorStatus,
  type SponsorReceiptForAnchor,
} from "../lib/sponsor-anchor";

const lib = readFileSync(new URL("../lib/account-label-admin.ts", import.meta.url), "utf8");
const route = readFileSync(new URL("../routes/admin-account-labels.ts", import.meta.url), "utf8");
const routesIndex = readFileSync(new URL("../routes/index.ts", import.meta.url), "utf8");
const accountLabels = readFileSync(new URL("../lib/account-labels.ts", import.meta.url), "utf8");

// Account labels slice B (owner-approved spec 2027-01-02): admin-panel
// label management — grant/revoke steward per pool, record/revoke
// verification, role history view — plus the Anchor Sponsor threshold in
// the Configure area. Labels stay structured data with an audit trail:
// revocation is a timestamp, never a delete; helper/sponsor are earned
// and can never be granted by an admin.
describe("account label administration (spec 2027-01-02 slice B)", () => {
  it("grants only steward (pool-scoped) and vendor (unscoped)", () => {
    expect(validateRoleGrantInput({ role: "steward", scope_community_id: 7 })).toEqual({
      ok: true,
      value: { role: "steward", scopeCommunityId: 7 },
    });
    expect(validateRoleGrantInput({ role: "vendor" })).toEqual({
      ok: true,
      value: { role: "vendor", scopeCommunityId: null },
    });
    expect(validateRoleGrantInput({ role: "steward" }).ok).toBe(false);
    expect(validateRoleGrantInput({ role: "steward", scope_community_id: null }).ok).toBe(false);
    expect(validateRoleGrantInput({ role: "vendor", scope_community_id: 7 }).ok).toBe(false);
    expect(validateRoleGrantInput({ role: "steward", scope_community_id: -1 }).ok).toBe(false);
    expect(validateRoleGrantInput({ role: "steward", scope_community_id: 1.5 }).ok).toBe(false);
    expect(validateRoleGrantInput({ role: "admin" }).ok).toBe(false);
    expect(validateRoleGrantInput({}).ok).toBe(false);
    expect(validateRoleGrantInput(null).ok).toBe(false);
  });

  it("refuses admin grants of the earned roles — helper and sponsor are never granted", () => {
    const helper = validateRoleGrantInput({ role: "helper" });
    expect(helper.ok).toBe(false);
    if (!helper.ok) expect(helper.error).toContain("earned, never granted");
    const sponsor = validateRoleGrantInput({ role: "sponsor" });
    expect(sponsor.ok).toBe(false);
    if (!sponsor.ok) expect(sponsor.error).toContain("sponsor flow");
  });

  it("validates verification records: known states, bounded subject and note", () => {
    expect(validateVerificationInput({ state: "verified" })).toEqual({
      ok: true,
      value: { subject: "account", state: "verified", note: null },
    });
    expect(validateVerificationInput({ state: "pending", note: "  EIN letter requested  " })).toEqual({
      ok: true,
      value: { subject: "account", state: "pending", note: "EIN letter requested" },
    });
    expect(validateVerificationInput({ state: "gold" }).ok).toBe(false);
    expect(validateVerificationInput({}).ok).toBe(false);
    expect(validateVerificationInput({ state: "verified", note: "x".repeat(501) }).ok).toBe(false);
    expect(validateVerificationInput({ state: "verified", subject: "" }).ok).toBe(false);
  });

  it("keeps history: revocation is a timestamped update, never a delete, and grants are idempotent", () => {
    expect(lib).not.toContain(".delete(");
    expect(lib).toContain("revoked_at: new Date()");
    expect(lib).toContain("revoked_by: adminUserId");
    expect(lib).toContain("granted_by: adminUserId");
    // An identical active grant returns as-is instead of stacking a row.
    expect(lib).toContain('status: "already_granted"');
    expect(lib).toContain("isNull(userRolesTable.revoked_at)");
    // The detail view is the audit trail: every grant row, newest first.
    expect(lib).toContain("role_history: roleHistory");
    expect(lib).toContain("orderBy(desc(userRolesTable.granted_at)");
  });

  it("stamps verification only in the verified state and upserts per (user, subject)", () => {
    expect(lib).toContain('input.state === "verified"');
    expect(lib).toContain("verified_by: verified ? adminUserId : null");
    expect(lib).toContain("verified_at: verified ? new Date() : null");
    expect(lib).toContain("onConflictDoUpdate");
    expect(lib).toContain("userVerificationsTable.subject");
  });

  it("exposes the admin-only label surface and registers the router", () => {
    for (const path of [
      '"/admin/users/:id/labels"',
      '"/admin/users/:id/roles"',
      '"/admin/users/:id/roles/:grantId/revoke"',
      '"/admin/users/:id/verification"',
      '"/admin/anchor-settings"',
    ]) {
      expect(route).toContain(path);
    }
    expect(route.match(/requireAdmin\(\)/g)?.length).toBe(6);
    expect(route.match(/requireAuth,/g)?.length).toBe(6);
    expect(routesIndex).toContain("adminAccountLabelsRouter");
  });

  it("stays money-blind: no standing, trust, or money writes anywhere in the slice", () => {
    for (const source of [lib, route]) {
      expect(source).not.toContain("trust_score");
      expect(source).not.toContain("benevolence_wallet");
      expect(source).not.toContain("stripe");
    }
  });
});

describe("anchor sponsor threshold configuration (slice B, Configure area)", () => {
  const receipt = (net: number): SponsorReceiptForAnchor => ({
    status: "succeeded",
    settlement_status: "available",
    net_amount_cents: net,
    amount_refunded_cents: 0,
    net_refunded_cents: 0,
    refund_net_verified: false,
    net_disputed_cents: 0,
    dispute_net_verified: false,
  });

  it("defaults to the $250 floor and honors a configured threshold", () => {
    expect(parseAnchorThresholdCents(undefined)).toBe(ANCHOR_THRESHOLD_CENTS);
    expect(parseAnchorThresholdCents("50000")).toBe(50_000);
    expect(parseAnchorThresholdCents("0")).toBe(ANCHOR_THRESHOLD_CENTS);
    expect(parseAnchorThresholdCents("-5")).toBe(ANCHOR_THRESHOLD_CENTS);
    expect(parseAnchorThresholdCents("abc")).toBe(ANCHOR_THRESHOLD_CENTS);
    expect(ANCHOR_THRESHOLD_SETTING_KEY).toBe("anchor_threshold_cents");
    // $300 settled: an anchor at the default $250 bar, not at a $500 bar.
    expect(computeSponsorAnchorStatus("approved", [receipt(30_000)]).is_anchor).toBe(true);
    expect(computeSponsorAnchorStatus("approved", [receipt(30_000)], 50_000).is_anchor).toBe(false);
    expect(computeSponsorAnchorStatus("approved", [receipt(30_000)], 50_000).anchor_threshold_cents).toBe(50_000);
  });

  it("validates admin threshold input within sane bounds", () => {
    expect(validateAnchorThresholdInput({ anchor_threshold_cents: 50_000 })).toEqual({
      ok: true,
      thresholdCents: 50_000,
    });
    expect(validateAnchorThresholdInput({ anchor_threshold_cents: 50 }).ok).toBe(false);
    expect(validateAnchorThresholdInput({ anchor_threshold_cents: 25_000.5 }).ok).toBe(false);
    expect(validateAnchorThresholdInput({ anchor_threshold_cents: "25000" }).ok).toBe(false);
    expect(validateAnchorThresholdInput({}).ok).toBe(false);
  });

  it("feeds the configured threshold into every anchor read path", () => {
    expect(accountLabels).toContain("getAnchorThresholdCents()");
    const civicFunding = readFileSync(new URL("../routes/civic-funding.ts", import.meta.url), "utf8");
    const govSponsors = readFileSync(new URL("../routes/gov-sponsors.ts", import.meta.url), "utf8");
    expect(civicFunding).toContain("await getAnchorThresholdCents()");
    expect(govSponsors).toContain("await getAnchorThresholdCents()");
  });
});
