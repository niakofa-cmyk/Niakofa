/**
 * Payout P3 — payout-release policy (adopted 2026-12-30).
 *
 * The adopted release package for a completed paid request:
 *   - the REQUESTER confirming completion releases the payout;
 *   - otherwise a 24h auto-release backstop applies — but only at or
 *     below the silence threshold. Money above that threshold NEVER
 *     releases on silence: it needs the requester's confirmation or an
 *     admin check, with a 72h deadline for that check to happen;
 *   - an open dispute holds ONLY the amount it contests (amount-level
 *     splitting): the undisputed remainder follows the normal rules
 *     below and can release while the dispute is open. A dispute with
 *     no quantified amount (disputed_amount NULL) holds the full
 *     amount — the conservative pre-split behavior;
 *   - an UNVERIFIED arrival verdict (P1 arrival gate) holds the release
 *     until the requester confirms — the requester's confirmation IS the
 *     non-GPS fallback evidence the adopted package calls for. A legacy
 *     completion with no verdict recorded (null) is not held on this
 *     ground: the gate did not exist when it arrived.
 *
 * This module only DECIDES. Slice 1 records the confirmation signal
 * (POST /requests/:id/confirm-completion stamps requester_confirmed_at).
 * Slice 2 consumes the decision in routes/requests.ts: completion defers
 * the external Stripe transfer, and confirm-completion triggers it when
 * this policy releases. Slice 3 is the 24h auto-release worker in
 * lib/scheduler.ts (processPayoutAutoReleases), which scans unconfirmed
 * completions past the backstop and calls the same release-gated helper.
 * Keeping the decision pure means every consumer shares exactly one
 * definition of "releasable".
 */

export const RELEASE_AUTO_AFTER_MS = 24 * 60 * 60 * 1000;
export const RELEASE_ADMIN_CHECK_DEADLINE_MS = 72 * 60 * 60 * 1000;
/** At or below this amount the 24h backstop may release on silence. */
export const RELEASE_SILENCE_MAX_AMOUNT = 30;

export type PayoutReleaseDecision =
  | "release_requester_confirmed"
  | "release_auto_backstop"
  | "release_partial_dispute"
  | "hold_pending_window"
  | "hold_dispute_open"
  | "hold_arrival_unverified"
  | "hold_admin_check";

export interface PayoutReleaseEvaluation {
  decision: PayoutReleaseDecision;
  releasable: boolean;
  /** Dollars that may transfer now (the undisputed portion when a
   *  quantified dispute is open; the full amount when none is). */
  releasable_amount: number;
  /** When the current hold next changes state, if time alone changes it. */
  next_transition_at: Date | null;
}

const toCents = (dollars: number) => Math.round(dollars * 100);

export function evaluatePayoutRelease(args: {
  completedAt: Date | string | null | undefined;
  requesterConfirmedAt: Date | string | null | undefined;
  arrivalEvidenceStatus: string | null | undefined;
  amount: number | null | undefined;
  /** Legacy full-hold signal: any open dispute holds everything. */
  disputeOpen: boolean;
  /** Total dollars contested by open disputes that quantified an
   *  amount. Ignored when disputeOpen is true (an unquantified open
   *  dispute holds the full amount). */
  disputedAmount?: number | null;
  now?: Date;
}): PayoutReleaseEvaluation {
  const now = args.now ?? new Date();
  const amount = args.amount ?? 0;

  // Amount-level split: how much of the payout an open dispute holds.
  // disputeOpen (an unquantified dispute exists) holds everything;
  // otherwise only the summed quantified contested amount is held.
  const disputedCents = args.disputeOpen
    ? toCents(amount)
    : Math.min(toCents(amount), Math.max(0, toCents(args.disputedAmount ?? 0)));
  const undisputedCents = toCents(amount) - disputedCents;
  const undisputed = undisputedCents / 100;
  const hasDisputeHold = disputedCents > 0;

  if (hasDisputeHold && undisputedCents <= 0) {
    return { decision: "hold_dispute_open", releasable: false, releasable_amount: 0, next_transition_at: null };
  }

  if (args.requesterConfirmedAt != null) {
    return hasDisputeHold
      ? { decision: "release_partial_dispute", releasable: true, releasable_amount: undisputed, next_transition_at: null }
      : { decision: "release_requester_confirmed", releasable: true, releasable_amount: amount, next_transition_at: null };
  }

  const arrivedUnverified =
    typeof args.arrivalEvidenceStatus === "string" &&
    args.arrivalEvidenceStatus.startsWith("unverified");
  if (arrivedUnverified) {
    return { decision: "hold_arrival_unverified", releasable: false, releasable_amount: 0, next_transition_at: null };
  }

  const completedMs =
    args.completedAt instanceof Date
      ? args.completedAt.getTime()
      : args.completedAt != null
        ? new Date(args.completedAt).getTime()
        : NaN;
  if (!Number.isFinite(completedMs)) {
    // No completion timestamp = not a completed request; nothing to release.
    return { decision: "hold_pending_window", releasable: false, releasable_amount: 0, next_transition_at: null };
  }

  const autoAt = completedMs + RELEASE_AUTO_AFTER_MS;

  if (undisputed > RELEASE_SILENCE_MAX_AMOUNT) {
    // Above the silence threshold there is no time-based release: the
    // 72h mark is the deadline for a confirm/admin check, not a release.
    // The threshold applies to the amount that would actually move —
    // the undisputed portion — not the contested total.
    return {
      decision: "hold_admin_check",
      releasable: false,
      releasable_amount: 0,
      next_transition_at: new Date(completedMs + RELEASE_ADMIN_CHECK_DEADLINE_MS),
    };
  }

  if (now.getTime() >= autoAt) {
    return hasDisputeHold
      ? { decision: "release_partial_dispute", releasable: true, releasable_amount: undisputed, next_transition_at: null }
      : { decision: "release_auto_backstop", releasable: true, releasable_amount: amount, next_transition_at: null };
  }
  return { decision: "hold_pending_window", releasable: false, releasable_amount: 0, next_transition_at: new Date(autoAt) };
}
