// ── Recurring-request owner gate ──────────────────────────────────────────────
// Creating a recurring subscription requires an approved account
// (requireApproved: approved, not suspended, not banned). The scheduler
// worker, however, fires occurrences with no caller, so it never re-checked
// the owner: an account suspended, banned, un-approved, or pending deletion
// after subscribing still auto-posted open requests, pushed nearby helpers,
// and could reserve Community Pool funds for pay-it-forward occurrences.
// The worker must apply the same eligibility bar at fire time.

export interface RecurringOwner {
  approval_status: string | null;
  is_suspended: boolean | null;
  trust_score: number | null;
  deletion_status: string | null;
}

/**
 * Pure decision (unit-tested): an occurrence may fire only for a live,
 * approved owner — the same bar requireApproved applies at creation, plus
 * deletion_status (a pending-deletion account must not spawn new requests
 * or pool reservations). A missing owner row never fires.
 */
export function recurringOwnerMayFire(owner: RecurringOwner | null | undefined): boolean {
  if (!owner) return false;
  if (owner.approval_status !== "approved") return false;
  if (owner.is_suspended === true) return false;
  if (owner.trust_score !== null && owner.trust_score <= -1) return false;
  if (owner.deletion_status !== "active") return false;
  return true;
}
