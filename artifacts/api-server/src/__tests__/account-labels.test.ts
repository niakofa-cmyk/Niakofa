import { readFileSync } from "node:fs";
import {
  assembleAccountLabels,
  normalizeAccountKind,
  type AccountLabelFacts,
} from "../lib/account-labels";

const lib = readFileSync(new URL("../lib/account-labels.ts", import.meta.url), "utf8");
const usersRoute = readFileSync(new URL("../routes/users.ts", import.meta.url), "utf8");
const schema = readFileSync(
  new URL("../../../../lib/db/src/schema/account-labels.ts", import.meta.url),
  "utf8",
);
const usersSchema = readFileSync(
  new URL("../../../../lib/db/src/schema/users.ts", import.meta.url),
  "utf8",
);
const migration = readFileSync(
  new URL("../../../../lib/db/migrations/0225_account_labels.sql", import.meta.url),
  "utf8",
);

const NO_FACTS: AccountLabelFacts = {
  account_kind: "member",
  is_helper: false,
  is_admin: false,
  granted_roles: [],
  has_approved_sponsor: false,
  sponsor_is_anchor: false,
  account_verified: false,
};

// Account labels slice A (owner-approved spec 2027-01-02): the three
// layers — kind, roles, earned markers — are assembled from the facts
// that prove them, kept separate, and stay money-blind. Admin is never
// a public label; staff render as the niakofa_team marker instead.
describe("account labels (§11 follow-on, spec 2027-01-02 slice A)", () => {
  it("defaults an unknown or missing kind to member", () => {
    expect(normalizeAccountKind(null)).toBe("member");
    expect(normalizeAccountKind("sponsor")).toBe("member");
    expect(normalizeAccountKind("church")).toBe("church");
    expect(assembleAccountLabels(NO_FACTS)).toEqual({ kind: "member", roles: [], markers: [] });
  });

  it("keeps the proven kind from the account record", () => {
    expect(assembleAccountLabels({ ...NO_FACTS, account_kind: "business" }).kind).toBe("business");
    expect(assembleAccountLabels({ ...NO_FACTS, account_kind: "charity" }).kind).toBe("charity");
  });

  it("derives helper from covenant acceptance and sponsor from the sponsor flow", () => {
    const labels = assembleAccountLabels({ ...NO_FACTS, is_helper: true, has_approved_sponsor: true });
    expect(labels.roles).toEqual([
      { role: "helper", scope_community_id: null },
      { role: "sponsor", scope_community_id: null },
    ]);
  });

  it("renders granted steward only with a pool scope, and vendor unscoped", () => {
    const labels = assembleAccountLabels({
      ...NO_FACTS,
      granted_roles: [
        { role: "steward", scope_community_id: null },
        { role: "steward", scope_community_id: 7 },
        { role: "vendor", scope_community_id: null },
        { role: "bogus", scope_community_id: null },
      ],
    });
    expect(labels.roles).toEqual([
      { role: "steward", scope_community_id: 7 },
      { role: "vendor", scope_community_id: null },
    ]);
  });

  it("dedupes a derived role against an identical grant row", () => {
    const labels = assembleAccountLabels({
      ...NO_FACTS,
      is_helper: true,
      granted_roles: [{ role: "helper", scope_community_id: null }],
    });
    expect(labels.roles).toEqual([{ role: "helper", scope_community_id: null }]);
  });

  it("grants markers only from evidence: verified record, settled anchor, staff team", () => {
    const labels = assembleAccountLabels({
      ...NO_FACTS,
      account_verified: true,
      sponsor_is_anchor: true,
      is_admin: true,
    });
    expect(labels.markers).toEqual(["verified", "anchor_sponsor", "niakofa_team"]);
    // The admin flag itself is never a label, role, or marker value.
    expect(JSON.stringify(labels)).not.toContain("admin\"");
    expect(labels.roles.map((r) => r.role)).not.toContain("admin" as never);
  });

  it("reads only active grants and the account verification subject", () => {
    expect(lib).toContain("isNull(userRolesTable.revoked_at)");
    expect(lib).toContain('eq(userVerificationsTable.subject, "account")');
    expect(lib).toContain('eq(userVerificationsTable.state, "verified")');
  });

  it("computes anchor from settled receipts via the sponsor-anchor lib, never a stored flag", () => {
    expect(lib).toContain("computeSponsorAnchorStatuses");
    expect(lib).toContain("governmentBudgetReceiptsTable");
    expect(lib).toContain('eq(governmentSponsorsTable.approval_status, "approved")');
    expect(lib).toContain('eq(governmentSponsorMembersTable.status, "active")');
  });

  it("is money-blind: the labels lib never touches standing, priority, or coverage fields", () => {
    expect(lib).not.toContain("trust_score");
    expect(lib).not.toContain("help_count");
    expect(lib).not.toContain("highest_tier_reached");
  });

  it("stores the three layers as structured data (migration 0225)", () => {
    expect(usersSchema).toContain('account_kind: text("account_kind")');
    expect(usersSchema).toContain('org_responsible_user_id: integer("org_responsible_user_id")');
    expect(schema).toContain('pgTable("user_roles"');
    expect(schema).toContain('pgTable("user_verifications"');
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS "user_roles"');
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS "user_verifications"');
    expect(migration).toContain(`SET "account_kind" = 'business' WHERE "account_type" = 'business'`);
  });

  it("serves labels on the public profile and on every session payload", () => {
    expect(usersRoute).toContain("account_labels: await getAccountLabels(user.id)");
    expect(usersRoute).toContain("account_labels: await getAccountLabels(safeUser.id)");
    // Signup intake: only business is a provable kind; sponsor is a role.
    expect(usersRoute).toContain('account_kind: account_type === "business" ? "business" : "member"');
  });
});
