/**
 * Account-approval denial must revoke live sessions.
 *
 * Suspend, ban, password change, logout, and account deletion all bump
 * users.token_version (and drop sockets), so tokens issued before the
 * action die at the next requireAuth check. Approval denial did not:
 * PATCH /admin/accounts/:id/approval flipped approval_status only, so a
 * denied account kept every requireAuth-only route — profile, settings,
 * request messages, password change — until its 30-day token expired,
 * because requireAuth deliberately does not block non-approved accounts
 * (pending accounts legitimately poll while awaiting review, and denial
 * was not part of its standing check). Realtime revalidation already
 * treated "denied" as dead, but only on its periodic sweep.
 *
 * Denial is therefore the one approval outcome that revokes: the route
 * bumps token_version, forces helper mode off, and disconnects sockets
 * in the same action. "pending" does NOT revoke — a pending account is
 * expected to stay signed in and hear the decision (see
 * ws-token-revalidation.ts) — and "approved" obviously does not.
 */
export function approvalStatusRevokesSession(status: string | null | undefined): boolean {
  return status === "denied";
}
