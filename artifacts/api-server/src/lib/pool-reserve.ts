import {
  ARRIVAL_FEE_CAP_CENTS,
  ARRIVAL_FEE_RATE,
  TRAVEL_EXPENSE_CAP_CENTS,
  TRAVEL_EXPENSE_RATE,
} from "./cancellation-policy";

/**
 * Pay It Forward funded-reserve check: a PIF request is only broadcast as
 * funded when the Community Pool's unrestricted balance, minus amounts already
 * reserved for in-flight PIF requests, covers both the helper's full accepted
 * compensation and the maximum applicable cancellation allowance (greater of
 * capped travel or verified-arrival allowance; the two never stack).
 */
export interface PifReserveCheck {
  funded: boolean;
  /** Dollars the pool can still commit to a new PIF request (never negative). */
  available: number;
  /** Total dollars needed (pledge + cancellation allowance). */
  required: number;
}

const toCents = (dollars: number) => Math.round(dollars * 100);

export function pifCancellationAllowanceCents(pledgeCents: number): number {
  if (pledgeCents <= 0) return 0;
  const travel = Math.min(Math.round(pledgeCents * TRAVEL_EXPENSE_RATE), TRAVEL_EXPENSE_CAP_CENTS);
  const arrival = Math.min(Math.round(pledgeCents * ARRIVAL_FEE_RATE), ARRIVAL_FEE_CAP_CENTS);
  return Math.max(travel, arrival);
}

export function pifRequiredReserveCents(pledgeCents: number): number {
  return Math.max(0, pledgeCents) + pifCancellationAllowanceCents(pledgeCents);
}

export function checkPifReserve(params: {
  pledge: number;
  unrestrictedBalance: number;
  outstandingPledges: number;
  /** Optional pre-summed allowance for in-flight requests (dollars). */
  outstandingAllowances?: number;
}): PifReserveCheck {
  const pledgeCents = toCents(params.pledge);
  const requiredCents = pifRequiredReserveCents(pledgeCents);
  const committedCents = toCents(params.outstandingPledges) + toCents(params.outstandingAllowances ?? 0);
  const availableCents = Math.max(0, toCents(params.unrestrictedBalance) - committedCents);
  return {
    funded: requiredCents <= availableCents,
    available: availableCents / 100,
    required: requiredCents / 100,
  };
}
