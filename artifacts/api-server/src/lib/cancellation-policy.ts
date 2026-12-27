import type { RequestPaymentType } from "./request-payment-type";

export type CancellationActor = "requester" | "helper" | "no_show";
export type CancellationStage =
  | "before_claim"
  | "after_claim_before_arrival"
  | "after_arrival_before_work"
  | "after_work_started"
  | "no_show";

export const TRAVEL_EXPENSE_RATE = 0.1;
export const TRAVEL_EXPENSE_CAP_CENTS = 1000;
export const ARRIVAL_FEE_RATE = 0.25;
export const ARRIVAL_FEE_CAP_CENTS = 1500;
export const NO_SHOW_WAIT_MS = 10 * 60 * 1000;
export const CANCELLATION_POLICY_VERSION = "cancellation-2026-12-27-v1";

/** Maximum separate preauthorization that can cover travel or verified arrival. */
export function maximumCancellationAuthorizationCents(grossCents: number): number {
  const gross = clampCents(grossCents);
  return Math.max(
    Math.min(Math.round(gross * TRAVEL_EXPENSE_RATE), TRAVEL_EXPENSE_CAP_CENTS),
    Math.min(Math.round(gross * ARRIVAL_FEE_RATE), ARRIVAL_FEE_CAP_CENTS),
  );
}

export interface CancellationPolicyInput {
  actor: CancellationActor;
  paymentType: RequestPaymentType;
  urgency: string;
  /** Accepted helper compensation in cents (never reduced by a helper-side platform fee). */
  grossCents: number;
  /** Confirmed requester payment in cents (Pay Now only; 0 when unpaid/emergency unpaid). */
  fundedCents: number;
  status: string;
  hasHelper: boolean;
  arrivedAt?: Date | null;
  workStartedAt?: Date | null;
  noShowNotifiedAt?: Date | null;
  now?: Date;
  /** Approved/verified out-of-pocket travel or expense in cents. */
  verifiedExpenseCents?: number;
  /** Admin/verified approval flag for a post-arrival helper-cancel expense. */
  expenseApproved?: boolean;
  /** Explicit policy acceptance recorded on this request. */
  policyAccepted?: boolean;
  /** Separate Stripe authorization is currently valid for this request. */
  travelAuthorized?: boolean;
  /** Capturable amount on the separate authorization, in cents. */
  travelAuthorizationMaxCents?: number;
  /** Stored arrival coordinates match the request location. */
  arrivalVerified?: boolean;
  /** Fraction of work completed once work has started (0..1). */
  completedShare?: number;
}

export interface CancellationPolicyResult {
  stage: CancellationStage;
  helperPayoutCents: number;
  /** Travel/expense reimbursement funded separately from the 100% requester refund when applicable. */
  travelReimbursementCents: number;
  requesterRefundCents: number;
  eligible: boolean;
  ineligibleReason?: string;
}

const clampCents = (n: number) => Math.max(0, Math.round(Number.isFinite(n) ? n : 0));

export function resolveCancellationStage(input: {
  actor: CancellationActor;
  status: string;
  hasHelper: boolean;
  arrivedAt?: Date | null;
  workStartedAt?: Date | null;
}): CancellationStage {
  if (input.actor === "no_show") return "no_show";
  if (input.workStartedAt) return "after_work_started";
  if (input.arrivedAt || input.status === "arrived") return "after_arrival_before_work";
  if (input.hasHelper || input.status === "claimed" || input.status === "en_route") {
    return "after_claim_before_arrival";
  }
  return "before_claim";
}

/** Arrival counts as verified when the helper's stored location was this close. */
export const ARRIVAL_VERIFY_METERS = 250;

export function isArrivalVerified(request: {
  lat?: number | null; lng?: number | null; arrival_lat?: number | null; arrival_lng?: number | null;
}): boolean {
  const { lat, lng, arrival_lat: aLat, arrival_lng: aLng } = request;
  if (lat == null || lng == null || aLat == null || aLng == null) return false;
  const rad = Math.PI / 180;
  const h = Math.sin(((aLat - lat) * rad) / 2) ** 2 +
    Math.cos(lat * rad) * Math.cos(aLat * rad) * Math.sin(((aLng - lng) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h)) <= ARRIVAL_VERIFY_METERS;
}

export function checkNoShowEvidence(input: {
  arrivedAt?: Date | null;
  noShowNotifiedAt?: Date | null;
  workStartedAt?: Date | null;
  now?: Date;
}): { ok: boolean; reason?: string } {
  if (input.workStartedAt) return { ok: false, reason: "Work has already started, so this is not a no-show." };
  if (!input.arrivedAt) return { ok: false, reason: "Arrival must be recorded before reporting a no-show." };
  if (!input.noShowNotifiedAt) return { ok: false, reason: "Requester must be notified before reporting a no-show." };
  // The wait runs from the later of arrival and notice, so the requester always gets it.
  const waitFrom = Math.max(input.arrivedAt.getTime(), input.noShowNotifiedAt.getTime());
  const elapsed = (input.now ?? new Date()).getTime() - waitFrom;
  if (elapsed < NO_SHOW_WAIT_MS) {
    return { ok: false, reason: "Wait at least 10 minutes after arriving and notifying the requester." };
  }
  return { ok: true };
}

/**
 * Approved cancellation and refund schedule (2026-12-26).
 * Helpers keep 100% of accepted compensation without a platform deduction.
 * Goodwill is voluntary (no guaranteed payout); unfunded emergency requests
 * carry no unfunded guarantee.
 */
export function calculateCancellationSettlement(input: CancellationPolicyInput): CancellationPolicyResult {
  const stage = resolveCancellationStage(input);
  const gross = clampCents(input.grossCents);
  const funded = input.paymentType === "immediate" ? Math.min(gross, clampCents(input.fundedCents)) : 0;
  const verifiedExpense = clampCents(input.verifiedExpenseCents ?? 0);
  const share = Math.min(1, Math.max(0, Number.isFinite(input.completedShare ?? 0) ? (input.completedShare ?? 0) : 0));
  const authorizedAllowance = Math.min(
    clampCents(input.travelAuthorizationMaxCents ?? 0),
    maximumCancellationAuthorizationCents(gross),
  );
  const travelAllowed = input.paymentType !== "immediate" || input.travelAuthorized === true;
  const travelCap = travelAllowed
    ? Math.min(verifiedExpense, Math.round(gross * TRAVEL_EXPENSE_RATE), TRAVEL_EXPENSE_CAP_CENTS, authorizedAllowance || (input.paymentType !== "immediate" ? Number.MAX_SAFE_INTEGER : 0))
    : 0;
  const arrivalCap = input.arrivalVerified && travelAllowed
    ? Math.min(Math.round(gross * ARRIVAL_FEE_RATE), ARRIVAL_FEE_CAP_CENTS, authorizedAllowance || (input.paymentType !== "immediate" ? Number.MAX_SAFE_INTEGER : 0))
    : 0;

  if (!input.policyAccepted) {
    return {
      stage: resolveCancellationStage(input),
      helperPayoutCents: 0,
      travelReimbursementCents: 0,
      requesterRefundCents: funded,
      eligible: true,
    };
  }

  if (stage === "no_show") {
    const ev = checkNoShowEvidence({ arrivedAt: input.arrivedAt, noShowNotifiedAt: input.noShowNotifiedAt, now: input.now });
    if (!ev.ok) {
      return { stage, helperPayoutCents: 0, travelReimbursementCents: 0, requesterRefundCents: 0, eligible: false, ineligibleReason: ev.reason };
    }
  }

  // Goodwill is voluntary — never generates a guaranteed payout or refund.
  if (input.paymentType === "goodwill" || gross <= 0) {
    return { stage, helperPayoutCents: 0, travelReimbursementCents: 0, requesterRefundCents: 0, eligible: true };
  }

  // Pay Now pays only out of money actually received: no unfunded guarantee
  // (an emergency request goes live before checkout and may be unpaid).
  const fundingCeiling = input.paymentType === "immediate" ? funded : gross;

  const prorated = Math.round(gross * share);

  let rawHelper = 0;
  let travel = 0;
  let refund = funded;

  if (input.actor === "no_show") {
    rawHelper = Math.min(arrivalCap, fundingCeiling);
    travel = rawHelper;
    // The service payment is refunded in full; the verified arrival allowance
    // is a separate preauthorized cancellation expense, never a deduction.
    refund = funded;
  } else if (input.actor === "requester") {
    if (stage === "before_claim") {
      rawHelper = 0;
      refund = funded;
    } else if (stage === "after_claim_before_arrival") {
      // Requester gets 100% refund; verified travel is capped at lesser of expense / 10% / $10.
      travel = input.paymentType === "immediate" && funded === 0 ? 0 : travelCap;
      rawHelper = travel;
      refund = funded;
    } else if (stage === "after_arrival_before_work") {
      rawHelper = Math.min(arrivalCap, fundingCeiling);
      travel = rawHelper;
      refund = funded;
    } else {
      rawHelper = Math.min(prorated, fundingCeiling);
      refund = Math.max(0, funded - rawHelper);
    }
  } else {
    // Helper cancels
    if (stage === "before_claim") {
      rawHelper = 0;
      refund = funded;
    } else if (stage === "after_claim_before_arrival") {
      rawHelper = input.expenseApproved ? Math.min(travelCap, fundingCeiling) : 0;
      travel = rawHelper;
      refund = funded;
    } else if (stage === "after_arrival_before_work") {
      rawHelper = input.expenseApproved ? Math.min(travelCap, fundingCeiling) : 0;
      travel = rawHelper;
      refund = funded;
    } else {
      rawHelper = Math.min(prorated, fundingCeiling);
      refund = Math.max(0, funded - rawHelper);
    }
  }

  return {
    stage,
    helperPayoutCents: rawHelper,
    travelReimbursementCents: travel,
    requesterRefundCents: refund,
    eligible: true,
  };
}
