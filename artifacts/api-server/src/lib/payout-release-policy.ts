/**
 * Payout P3 — payout-release policy (adopted 2026-12-30).
 *
 * The adopted release package for a completed paid request:
 *   - the REQUESTER confirming completion releases the payout;
 *   - otherwise a 24h auto-release backstop applies — but only at or
 *     below the silence threshold. Money above that threshold NEVER
 *     releases on silence: it needs the requester's confirmation or an
 *     admin check, with a 72h deadline for that check to happen;
 *   - an open dispute holds the release (amount-level splitting of a
 *     dispute is handled where disputes are settled; at the request
 *     level any open dispute holds);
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
  | "hold_pending_window"
  | "hold_dispute_open"
  | "hold_arrival_unverified"
  | "hold_admin_check";

export interface PayoutReleaseEvaluation {
  decision: PayoutReleaseDecision;
  releasable: boolean;
  /** When the current hold next changes state, if time alone changes it. */
  next_transition_at: Date | null;
}

export function evaluatePayoutRelease(args: {
  completedAt: Date | string | null | undefined;
  requesterConfirmedAt: Date | string | null | undefined;
  arrivalEvidenceStatus: string | null | undefined;
  amount: number | null | undefined;
  disputeOpen: boolean;
  now?: Date;
}): PayoutReleaseEvaluation {
  const now = args.now ?? new Date();

  if (args.disputeOpen) {
    return { decision: "hold_dispute_open", releasable: false, next_transition_at: null };
  }

  if (args.requesterConfirmedAt != null) {
    return { decision: "release_requester_confirmed", releasable: true, next_transition_at: null };
  }

  const arrivedUnverified =
    typeof args.arrivalEvidenceStatus === "string" &&
    args.arrivalEvidenceStatus.startsWith("unverified");
  if (arrivedUnverified) {
    return { decision: "hold_arrival_unverified", releasable: false, next_transition_at: null };
  }

  const completedMs =
    args.completedAt instanceof Date
      ? args.completedAt.getTime()
      : args.completedAt != null
        ? new Date(args.completedAt).getTime()
        : NaN;
  if (!Number.isFinite(completedMs)) {
    // No completion timestamp = not a completed request; nothing to release.
    return { decision: "hold_pending_window", releasable: false, next_transition_at: null };
  }

  const amount = args.amount ?? 0;
  const autoAt = completedMs + RELEASE_AUTO_AFTER_MS;

  if (amount > RELEASE_SILENCE_MAX_AMOUNT) {
    // Above the silence threshold there is no time-based release: the
    // 72h mark is the deadline for a confirm/admin check, not a release.
    return {
      decision: "hold_admin_check",
      releasable: false,
      next_transition_at: new Date(completedMs + RELEASE_ADMIN_CHECK_DEADLINE_MS),
    };
  }

  if (now.getTime() >= autoAt) {
    return { decision: "release_auto_backstop", releasable: true, next_transition_at: null };
  }
  return { decision: "hold_pending_window", releasable: false, next_transition_at: new Date(autoAt) };
}
