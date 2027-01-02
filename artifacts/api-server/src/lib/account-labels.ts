import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  db,
  usersTable,
  userRolesTable,
  userVerificationsTable,
  governmentSponsorsTable,
  governmentSponsorMembersTable,
  governmentBudgetReceiptsTable,
  ACCOUNT_KINDS,
  ACCOUNT_ROLES,
  type AccountKind,
  type AccountRole,
} from "@workspace/db";
import {
  computeSponsorAnchorStatuses,
  type SponsorReceiptForAnchor,
} from "./sponsor-anchor";
import { getAnchorThresholdCents } from "./anchor-threshold";

/**
 * Account labels (owner-approved spec 2027-01-02), slice A: one source of
 * truth that assembles an account's labels from the facts that prove
 * them, for the profile surfaces. The three layers stay separate:
 *
 *   kind    — Layer 1, what the account IS (users.account_kind).
 *   roles   — Layer 2, what the account DOES. helper is derived from
 *             covenant acceptance (the covenant gates helper onboarding;
 *             is_helper is its durable record), sponsor from the sponsor
 *             flow (an approved sponsor entity the user submitted or is
 *             an active member of), steward/vendor from active
 *             user_roles grants.
 *   markers — Layer 3, what the account has PROVEN. verified from a
 *             verified user_verifications record; anchor_sponsor
 *             COMPUTED from settled, receipt-verified underwriting via
 *             lib/sponsor-anchor (never stored — a refund or dispute
 *             revokes it on the next read); niakofa_team for staff
 *             accounts. The is_admin flag itself is NEVER exposed as a
 *             label (spec guardrail 3) — "Admin" appears only inside
 *             the admin panel.
 *
 * Money-blind guardrail: nothing here reads or writes trust, standing,
 * priority, or coverage. Labels describe; they never rank.
 */

export type AccountMarker = "verified" | "anchor_sponsor" | "niakofa_team";
export const ACCOUNT_MARKERS: readonly AccountMarker[] = [
  "verified",
  "anchor_sponsor",
  "niakofa_team",
];

export interface AccountRoleLabel {
  role: AccountRole;
  /** Community pool a steward appointment is scoped to; null otherwise. */
  scope_community_id: number | null;
}

export interface AccountLabels {
  kind: AccountKind;
  roles: AccountRoleLabel[];
  markers: AccountMarker[];
}

export interface AccountLabelFacts {
  account_kind: string | null;
  is_helper: boolean;
  is_admin: boolean;
  /** Active (unrevoked) user_roles grant rows. */
  granted_roles: { role: string; scope_community_id: number | null }[];
  /** The user submitted, or is an active member of, an approved sponsor. */
  has_approved_sponsor: boolean;
  /** One of those sponsors currently computes as an anchor. */
  sponsor_is_anchor: boolean;
  /** A user_verifications row for subject "account" is verified. */
  account_verified: boolean;
}

export function normalizeAccountKind(value: string | null | undefined): AccountKind {
  return (ACCOUNT_KINDS as readonly string[]).includes(value ?? "")
    ? (value as AccountKind)
    : "member";
}

/** Pure assembly: facts in, labels out. Unit-tested without a database. */
export function assembleAccountLabels(facts: AccountLabelFacts): AccountLabels {
  const rolesByKey = new Map<string, AccountRoleLabel>();
  const addRole = (role: AccountRole, scopeCommunityId: number | null) => {
    const key = `${role}:${scopeCommunityId ?? ""}`;
    if (!rolesByKey.has(key)) rolesByKey.set(key, { role, scope_community_id: scopeCommunityId });
  };

  if (facts.is_helper) addRole("helper", null);
  if (facts.has_approved_sponsor) addRole("sponsor", null);
  for (const grant of facts.granted_roles) {
    if (!(ACCOUNT_ROLES as readonly string[]).includes(grant.role)) continue;
    // A steward grant without a pool scope proves nothing — stewards are
    // appointed per community pool, so an unscoped row never renders.
    if (grant.role === "steward" && grant.scope_community_id == null) continue;
    addRole(grant.role as AccountRole, grant.scope_community_id ?? null);
  }
  const roles = [...rolesByKey.values()].sort((a, b) =>
    ACCOUNT_ROLES.indexOf(a.role) - ACCOUNT_ROLES.indexOf(b.role),
  );

  const markers: AccountMarker[] = [];
  if (facts.account_verified) markers.push("verified");
  if (facts.sponsor_is_anchor) markers.push("anchor_sponsor");
  if (facts.is_admin) markers.push("niakofa_team");

  return { kind: normalizeAccountKind(facts.account_kind), roles, markers };
}

/** Batch fact-fetch + assembly for a set of users (profile surfaces). */
export async function getAccountLabelsForUsers(
  userIds: readonly number[],
): Promise<Map<number, AccountLabels>> {
  const out = new Map<number, AccountLabels>();
  const ids = [...new Set(userIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) return out;

  const users = await db
    .select({
      id: usersTable.id,
      account_kind: usersTable.account_kind,
      is_helper: usersTable.is_helper,
      is_admin: usersTable.is_admin,
    })
    .from(usersTable)
    .where(inArray(usersTable.id, ids));

  const grants = await db
    .select({
      user_id: userRolesTable.user_id,
      role: userRolesTable.role,
      scope_community_id: userRolesTable.scope_community_id,
    })
    .from(userRolesTable)
    .where(and(inArray(userRolesTable.user_id, ids), isNull(userRolesTable.revoked_at)));

  const verifications = await db
    .select({ user_id: userVerificationsTable.user_id })
    .from(userVerificationsTable)
    .where(
      and(
        inArray(userVerificationsTable.user_id, ids),
        eq(userVerificationsTable.subject, "account"),
        eq(userVerificationsTable.state, "verified"),
      ),
    );

  // Sponsor facts: approved sponsor entities the user submitted, plus
  // approved entities where the user is an ACTIVE member.
  const submitted = await db
    .select({
      id: governmentSponsorsTable.id,
      approval_status: governmentSponsorsTable.approval_status,
      submitted_by_user_id: governmentSponsorsTable.submitted_by_user_id,
    })
    .from(governmentSponsorsTable)
    .where(
      and(
        inArray(governmentSponsorsTable.submitted_by_user_id, ids),
        eq(governmentSponsorsTable.approval_status, "approved"),
      ),
    );
  const memberships = await db
    .select({
      sponsor_id: governmentSponsorMembersTable.government_sponsor_id,
      user_id: governmentSponsorMembersTable.user_id,
      approval_status: governmentSponsorsTable.approval_status,
    })
    .from(governmentSponsorMembersTable)
    .innerJoin(
      governmentSponsorsTable,
      eq(governmentSponsorMembersTable.government_sponsor_id, governmentSponsorsTable.id),
    )
    .where(
      and(
        inArray(governmentSponsorMembersTable.user_id, ids),
        eq(governmentSponsorMembersTable.status, "active"),
        eq(governmentSponsorsTable.approval_status, "approved"),
      ),
    );

  const sponsorIdsByUser = new Map<number, Set<number>>();
  const sponsorStatus = new Map<number, string>();
  const linkSponsor = (userId: number, sponsorId: number, approvalStatus: string) => {
    sponsorStatus.set(sponsorId, approvalStatus);
    const set = sponsorIdsByUser.get(userId) ?? new Set<number>();
    set.add(sponsorId);
    sponsorIdsByUser.set(userId, set);
  };
  for (const row of submitted) linkSponsor(row.submitted_by_user_id, row.id, row.approval_status);
  for (const row of memberships) linkSponsor(row.user_id, row.sponsor_id, row.approval_status);

  // Anchor is computed from settled receipts, exactly as the sponsor
  // surfaces compute it — never stored, so it revokes itself on refund.
  const anchorBySponsor = new Map<number, boolean>();
  const allSponsorIds = [...sponsorStatus.keys()];
  if (allSponsorIds.length > 0) {
    const receiptRows = await db
      .select({
        government_sponsor_id: governmentBudgetReceiptsTable.government_sponsor_id,
        status: governmentBudgetReceiptsTable.status,
        settlement_status: governmentBudgetReceiptsTable.settlement_status,
        net_amount_cents: governmentBudgetReceiptsTable.net_amount_cents,
        amount_refunded_cents: governmentBudgetReceiptsTable.amount_refunded_cents,
        net_refunded_cents: governmentBudgetReceiptsTable.net_refunded_cents,
        refund_net_verified: governmentBudgetReceiptsTable.refund_net_verified,
        net_disputed_cents: governmentBudgetReceiptsTable.net_disputed_cents,
        dispute_net_verified: governmentBudgetReceiptsTable.dispute_net_verified,
      })
      .from(governmentBudgetReceiptsTable)
      .where(inArray(governmentBudgetReceiptsTable.government_sponsor_id, allSponsorIds));
    const bySponsor = new Map<number, SponsorReceiptForAnchor[]>();
    for (const row of receiptRows) {
      const list = bySponsor.get(row.government_sponsor_id) ?? [];
      list.push(row);
      bySponsor.set(row.government_sponsor_id, list);
    }
    const statuses = computeSponsorAnchorStatuses(
      allSponsorIds.map((id) => ({ id, approval_status: sponsorStatus.get(id) ?? "" })),
      bySponsor,
      await getAnchorThresholdCents(),
    );
    for (const [id, status] of statuses) anchorBySponsor.set(id, status.is_anchor);
  }

  const grantsByUser = new Map<number, { role: string; scope_community_id: number | null }[]>();
  for (const grant of grants) {
    const list = grantsByUser.get(grant.user_id) ?? [];
    list.push({ role: grant.role, scope_community_id: grant.scope_community_id });
    grantsByUser.set(grant.user_id, list);
  }
  const verifiedUsers = new Set(verifications.map((row) => row.user_id));

  for (const user of users) {
    const sponsorIds = sponsorIdsByUser.get(user.id) ?? new Set<number>();
    out.set(
      user.id,
      assembleAccountLabels({
        account_kind: user.account_kind,
        is_helper: user.is_helper,
        is_admin: user.is_admin,
        granted_roles: grantsByUser.get(user.id) ?? [],
        has_approved_sponsor: sponsorIds.size > 0,
        sponsor_is_anchor: [...sponsorIds].some((id) => anchorBySponsor.get(id) === true),
        account_verified: verifiedUsers.has(user.id),
      }),
    );
  }
  return out;
}

export async function getAccountLabels(userId: number): Promise<AccountLabels> {
  const labels = await getAccountLabelsForUsers([userId]);
  return labels.get(userId) ?? { kind: "member", roles: [], markers: [] };
}
