import { and, asc, eq, inArray } from "drizzle-orm";
import { db, governmentRequestFundingTable } from "@workspace/db";
import { logger } from "./logger";

// Secured-funding stacking (payment redesign item 1, adopted 2026-12-30):
// a request's funding stack is requester + sponsor + authorized pool
// allocation, and only secured funds are advertised. Approved government
// sponsor allocations are cash-backed at approval time (civic-funding
// checks confirmed receipts before committing) and the payout gate
// already counts them as secured funding — but no request read ever
// surfaced them, so a helper weighing a claim saw only the requester's
// amount and could not tell that sponsor money stood behind the request.
// These helpers expose the approved-allocation total per request (an
// amount only — never the sponsor's identity, which stays opt-in per
// the pool public-figure tightening).

export interface SponsorFundingRow {
  request_id: number;
  amount: string | number;
  status: string;
}

/** Sum APPROVED sponsor allocations per request, rounded to cents. */
export function sumApprovedSponsorFunding(rows: SponsorFundingRow[]): Map<number, number> {
  const totals = new Map<number, number>();
  for (const row of rows) {
    if (row.status !== "approved") continue;
    const amount = Number(row.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    totals.set(row.request_id, (totals.get(row.request_id) ?? 0) + amount);
  }
  for (const [requestId, total] of totals) {
    totals.set(requestId, Math.round(total * 100) / 100);
  }
  return totals;
}

/**
 * Approved sponsor funding totals for a set of requests. Display-only:
 * a read failure omits the sponsor leg rather than failing the request
 * read or overstating what is secured.
 */
export async function getApprovedSponsorFundingByRequestIds(
  requestIds: number[],
): Promise<Map<number, number>> {
  if (requestIds.length === 0) return new Map();
  try {
    const rows = await db
      .select({
        request_id: governmentRequestFundingTable.request_id,
        amount: governmentRequestFundingTable.amount,
        status: governmentRequestFundingTable.status,
      })
      .from(governmentRequestFundingTable)
      .where(and(
        inArray(governmentRequestFundingTable.request_id, requestIds),
        eq(governmentRequestFundingTable.status, "approved"),
      ));
    return sumApprovedSponsorFunding(rows);
  } catch (err) {
    logger.warn({ err, request_count: requestIds.length }, "sponsor funding read failed — omitting sponsor amounts from request views");
    return new Map();
  }
}

export interface ApprovedSponsorAllocation {
  budget_id: number;
  amount: string | number;
}

/**
 * Approved sponsor allocations for ONE request, oldest first — the
 * settlement input for the PIF waterfall (sponsors first, pool second;
 * see lib/pif-waterfall.ts). Unlike the display helper above this one is
 * per-budget, because each budget's reserve must be drawn down by its
 * own ledger leg. A read failure returns no allocations: the completion
 * front then falls back to the pre-waterfall behavior (pool fronts the
 * full pledge), so a sponsor-read hiccup never leaves a helper unpaid —
 * it only defers the ordering to the next request.
 */
export async function getApprovedSponsorAllocations(
  requestId: number,
): Promise<ApprovedSponsorAllocation[]> {
  try {
    const rows = await db
      .select({
        budget_id: governmentRequestFundingTable.budget_id,
        amount: governmentRequestFundingTable.amount,
      })
      .from(governmentRequestFundingTable)
      .where(and(
        eq(governmentRequestFundingTable.request_id, requestId),
        eq(governmentRequestFundingTable.status, "approved"),
      ))
      .orderBy(asc(governmentRequestFundingTable.id));
    return rows;
  } catch (err) {
    logger.warn({ err, request_id: requestId }, "sponsor allocation read failed — pool will front the full PIF pledge");
    return [];
  }
}
