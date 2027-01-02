import { and, desc, eq, isNull } from "drizzle-orm";
import {
  db,
  usersTable,
  communitiesTable,
  userRolesTable,
  userVerificationsTable,
  GRANTABLE_ACCOUNT_ROLES,
  VERIFICATION_STATES,
  type GrantableAccountRole,
  type UserRole,
  type UserVerification,
} from "@workspace/db";
import { getAccountLabels, type AccountLabels } from "./account-labels";

/**
 * Account-label administration (owner-approved spec 2027-01-02, slice B):
 * the write side of the label system, exercised only from the admin
 * panel. Slice A built the read model (lib/account-labels); this module
 * is how the facts behind it change:
 *
 *   - Role grants: an admin may grant/revoke ONLY the grantable roles
 *     (steward, scoped to one community pool; vendor, unscoped). helper
 *     is earned through the helper covenant and sponsor through the
 *     sponsor flow — an admin grant of either is refused, because a
 *     label must tell the truth about how it was earned. Revocation is
 *     a timestamp on the grant row, never a delete (spec guardrail 5:
 *     history is kept; corrections are new state).
 *   - Verification: the account-subject verification record moves
 *     between unverified / pending / verified; only "verified" stamps
 *     verified_by / verified_at. The record asserts the org's existence
 *     was checked — never 501(c)(3) status or tax deductibility.
 *
 * Money-blind guardrail: nothing here reads or writes trust, standing,
 * priority, or coverage. Labels describe; they never rank.
 */

export interface RoleGrantInput {
  role: GrantableAccountRole;
  scopeCommunityId: number | null;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** Validate a role-grant request body (pure; unit-tested). */
export function validateRoleGrantInput(body: unknown): ValidationResult<RoleGrantInput> {
  const input = (body ?? {}) as { role?: unknown; scope_community_id?: unknown };
  if (input.role === "helper" || input.role === "sponsor") {
    return {
      ok: false,
      error: `The ${input.role} role is earned, never granted by an admin — helper comes from accepting the helper covenant and sponsor from the sponsor flow.`,
    };
  }
  if (!(GRANTABLE_ACCOUNT_ROLES as readonly unknown[]).includes(input.role)) {
    return {
      ok: false,
      error: `role must be one of: ${GRANTABLE_ACCOUNT_ROLES.join(", ")}.`,
    };
  }
  const role = input.role as GrantableAccountRole;
  const scope = input.scope_community_id ?? null;
  if (scope !== null && (typeof scope !== "number" || !Number.isInteger(scope) || scope <= 0)) {
    return { ok: false, error: "scope_community_id must be a positive integer or null." };
  }
  if (role === "steward" && scope === null) {
    return {
      ok: false,
      error: "A steward appointment is scoped to one community pool — scope_community_id is required.",
    };
  }
  if (role === "vendor" && scope !== null) {
    return { ok: false, error: "The vendor role is not pool-scoped — omit scope_community_id." };
  }
  return { ok: true, value: { role, scopeCommunityId: scope } };
}

export interface VerificationInput {
  subject: string;
  state: string;
  note: string | null;
}

/** Validate a verification-record request body (pure; unit-tested). */
export function validateVerificationInput(body: unknown): ValidationResult<VerificationInput> {
  const input = (body ?? {}) as { subject?: unknown; state?: unknown; note?: unknown };
  if (!(VERIFICATION_STATES as readonly unknown[]).includes(input.state)) {
    return {
      ok: false,
      error: `state must be one of: ${VERIFICATION_STATES.join(", ")}.`,
    };
  }
  const subject = input.subject ?? "account";
  if (typeof subject !== "string" || subject.trim().length === 0 || subject.trim().length > 64) {
    return { ok: false, error: "subject must be a non-empty string of at most 64 characters." };
  }
  const note = input.note ?? null;
  if (note !== null && (typeof note !== "string" || note.trim().length > 500)) {
    return { ok: false, error: "note must be a string of at most 500 characters." };
  }
  return {
    ok: true,
    value: {
      subject: subject.trim(),
      state: input.state as string,
      note: typeof note === "string" && note.trim() ? note.trim() : null,
    },
  };
}

export class AccountLabelAdminError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function requireUser(userId: number) {
  const [user] = await db
    .select({
      id: usersTable.id,
      name: usersTable.name,
      username: usersTable.username,
      email: usersTable.email,
      account_kind: usersTable.account_kind,
    })
    .from(usersTable)
    .where(eq(usersTable.id, userId));
  if (!user) throw new AccountLabelAdminError("No account found with that id.", 404);
  return user;
}

export interface GrantRoleResult {
  status: "granted" | "already_granted";
  grant: UserRole;
}

/** Grant a role. Idempotent: an identical ACTIVE grant is returned as-is. */
export async function grantAccountRole(
  userId: number,
  input: RoleGrantInput,
  adminUserId: number | null,
): Promise<GrantRoleResult> {
  await requireUser(userId);
  if (input.role === "steward") {
    const [community] = await db
      .select({ id: communitiesTable.id })
      .from(communitiesTable)
      .where(eq(communitiesTable.id, input.scopeCommunityId as number));
    if (!community) {
      throw new AccountLabelAdminError(
        "scope_community_id does not match an existing community pool.",
        400,
      );
    }
  }
  const scopeCondition =
    input.scopeCommunityId === null
      ? isNull(userRolesTable.scope_community_id)
      : eq(userRolesTable.scope_community_id, input.scopeCommunityId);
  const [existing] = await db
    .select()
    .from(userRolesTable)
    .where(
      and(
        eq(userRolesTable.user_id, userId),
        eq(userRolesTable.role, input.role),
        scopeCondition,
        isNull(userRolesTable.revoked_at),
      ),
    );
  if (existing) return { status: "already_granted", grant: existing };
  const [grant] = await db
    .insert(userRolesTable)
    .values({
      user_id: userId,
      role: input.role,
      scope_community_id: input.scopeCommunityId,
      granted_by: adminUserId,
    })
    .returning();
  return { status: "granted", grant };
}

export interface RevokeRoleResult {
  status: "revoked" | "already_revoked";
  grant: UserRole;
}

/** Revoke a grant: a timestamp on the row — the history is never deleted. */
export async function revokeAccountRole(
  userId: number,
  grantId: number,
  adminUserId: number | null,
): Promise<RevokeRoleResult> {
  const [grant] = await db
    .select()
    .from(userRolesTable)
    .where(and(eq(userRolesTable.id, grantId), eq(userRolesTable.user_id, userId)));
  if (!grant) throw new AccountLabelAdminError("No role grant found with that id for this account.", 404);
  if (grant.revoked_at) return { status: "already_revoked", grant };
  const [updated] = await db
    .update(userRolesTable)
    .set({ revoked_at: new Date(), revoked_by: adminUserId })
    .where(eq(userRolesTable.id, grantId))
    .returning();
  return { status: "revoked", grant: updated };
}

/**
 * Record a verification state. Upserts the (user, subject) record; only a
 * move to "verified" stamps who/when — any other state clears the stamp,
 * so the record can never claim a verification that is not current.
 */
export async function setAccountVerification(
  userId: number,
  input: VerificationInput,
  adminUserId: number | null,
): Promise<UserVerification> {
  await requireUser(userId);
  const verified = input.state === "verified";
  const values = {
    user_id: userId,
    subject: input.subject,
    state: input.state,
    verified_by: verified ? adminUserId : null,
    verified_at: verified ? new Date() : null,
    note: input.note,
  };
  const [record] = await db
    .insert(userVerificationsTable)
    .values(values)
    .onConflictDoUpdate({
      target: [userVerificationsTable.user_id, userVerificationsTable.subject],
      set: {
        state: values.state,
        verified_by: values.verified_by,
        verified_at: values.verified_at,
        note: values.note,
        updated_at: new Date(),
      },
    })
    .returning();
  return record;
}

export interface AccountLabelDetail {
  user: {
    id: number;
    name: string;
    username: string | null;
    email: string;
    account_kind: string | null;
  };
  labels: AccountLabels;
  /** Every grant row ever recorded for the account, newest first —
   *  revoked rows included: this is the audit trail, not just the state. */
  role_history: UserRole[];
  verifications: UserVerification[];
}

/** Full label detail for the admin panel: assembled labels + raw history. */
export async function getAccountLabelDetail(userId: number): Promise<AccountLabelDetail> {
  const user = await requireUser(userId);
  const [labels, roleHistory, verifications] = await Promise.all([
    getAccountLabels(userId),
    db
      .select()
      .from(userRolesTable)
      .where(eq(userRolesTable.user_id, userId))
      .orderBy(desc(userRolesTable.granted_at), desc(userRolesTable.id)),
    db
      .select()
      .from(userVerificationsTable)
      .where(eq(userVerificationsTable.user_id, userId))
      .orderBy(desc(userVerificationsTable.updated_at), desc(userVerificationsTable.id)),
  ]);
  return { user, labels, role_history: roleHistory, verifications };
}
