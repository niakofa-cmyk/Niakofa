/**
 * Pay It Forward funded-reserve check (approved hybrid payment model):
 * a PIF request is only dispatched when the Community Pool's unrestricted
 * balance, minus pledges already committed to in-flight PIF requests, can
 * front the new pledge at completion. Otherwise the helper would finish
 * the work with no funded payment behind the promised amount.
 */
export interface PifReserveCheck {
  funded: boolean;
  /** Dollars the pool can still commit to a new PIF pledge (never negative). */
  available: number;
}

export function checkPifReserve(params: {
  pledge: number;
  unrestrictedBalance: number;
  outstandingPledges: number;
}): PifReserveCheck {
  const toCents = (dollars: number) => Math.round(dollars * 100);
  const availableCents = Math.max(
    0,
    toCents(params.unrestrictedBalance) - toCents(params.outstandingPledges),
  );
  return {
    funded: toCents(params.pledge) <= availableCents,
    available: availableCents / 100,
  };
}
