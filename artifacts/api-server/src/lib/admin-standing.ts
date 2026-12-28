/**
 * Admin powers require an account in good standing, not just is_admin.
 *
 * Account approval denial/pending flips approval_status without clearing
 * is_admin (and toggle-admin can grant is_admin to a not-yet-approved
 * account), so a bare is_admin check let a pending/denied admin keep full
 * admin powers — exact request coordinates, other people's messages and
 * attachments, helper approvals — bypassing the approval queue every
 * other account must pass. requireAdmin and every manual admin check in
 * core routes must use this predicate.
 */
export interface AdminStanding {
  is_admin?: boolean | null;
  approval_status?: string | null;
  is_suspended?: boolean | null;
  trust_score?: number | null;
  deletion_status?: string | null;
}

export function isActiveApprovedAdmin(user: AdminStanding | null | undefined): boolean {
  return user?.is_admin === true
    && user.approval_status === "approved"
    && user.is_suspended === false
    && (user.trust_score == null || user.trust_score > -1)
    && user.deletion_status === "active";
}
