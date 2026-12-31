/**
 * Pay It Forward waterfall — one outstanding front per requester
 * (adopted 2026-12-30, payment redesign item 3).
 *
 * The Community Pool fronts at most one PIF request per neighbor at a
 * time: a second front waits until the first is repaid or resolved.
 * That keeps the revolving fronting reserve from concentrating in a
 * few requesters and is the per-requester companion to the $30
 * per-request front cap (PIF_FRONT_CAP).
 *
 * A front is OUTSTANDING when money is committed or owed:
 *   - In flight: the request is still live (open / claimed / en_route /
 *     arrived / helper_cancelled_pending_choice) with a positive front
 *     amount. The reserve gate already treats these as committed
 *     against the pool balance, so the front is spoken for from
 *     broadcast until the request completes or is cancelled.
 *   - Completed but unpaid: the pool fronted the helper and the
 *     requester's pledge is still unresolved — pledge_status 'active'
 *     or 'defaulted' with a remaining balance. 'repaid', 'forgiven',
 *     and 'written_off' are resolved and never block.
 *
 * A cancelled request never fronted (or its commitment was released),
 * and a $0 PIF post carries no front at all, so neither blocks.
 * Pay Now and Goodwill requests are not fronts and are never counted.
 */

export interface PifFrontCandidate {
  id?: number;
  status: string;
  pledge_status: string;
  pay_it_forward_amount: number | null;
  pledge_amount: number | null;
  pledge_paid: number | null;
}

/** Live request statuses whose PIF front is committed at broadcast. */
export const PIF_IN_FLIGHT_STATUSES = [
  "open",
  "claimed",
  "en_route",
  "arrived",
  "helper_cancelled_pending_choice",
] as const;

/** Pledge states that still owe the pool money. */
const UNRESOLVED_PLEDGE_STATUSES = new Set(["active", "defaulted"]);

// Float dust guard: pledge_paid is capped at pledge_amount on write,
// but legacy rows can carry sub-cent residue.
const CENT_EPSILON = 0.001;

function effectiveFront(row: PifFrontCandidate): number {
  // resolvePifAmounts stores one amount in both columns for PIF, but
  // legacy rows may carry only one of them — take whichever is set.
  return row.pay_it_forward_amount ?? row.pledge_amount ?? 0;
}

export function isOutstandingPifFront(row: PifFrontCandidate): boolean {
  if (effectiveFront(row) <= 0) return false;
  if ((PIF_IN_FLIGHT_STATUSES as readonly string[]).includes(row.status)) {
    return true;
  }
  if (row.status !== "completed") return false;
  if (!UNRESOLVED_PLEDGE_STATUSES.has(row.pledge_status)) return false;
  const pledged = row.pledge_amount ?? row.pay_it_forward_amount ?? 0;
  const paid = row.pledge_paid ?? 0;
  return pledged > 0 && paid + CENT_EPSILON < pledged;
}

/** First outstanding front among a requester's PIF requests, or null. */
export function findOutstandingPifFront<T extends PifFrontCandidate>(
  rows: readonly T[],
): T | null {
  return rows.find(isOutstandingPifFront) ?? null;
}
