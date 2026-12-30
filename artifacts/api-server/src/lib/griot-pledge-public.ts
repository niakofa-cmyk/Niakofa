/**
 * Griot cross-hub pledge privacy (adopted tightening, 2026-12-30).
 *
 * A hub pledge's free-text `message` is leader-authored prose about a
 * hub in crisis — it is NEVER public. Exact per-pledge amounts are not
 * public either: amounts are aggregate-only outside the hub's own
 * leadership. The unauthenticated transparency feed
 * (GET /griot/hubs/:id/pledges) therefore returns, per pledge, only a
 * coarse amount band plus the sending hub and date, and exposes the
 * exact amount solely as a summed aggregate across the whole feed.
 * The same rule applies to websocket broadcasts: a `crisis_update`
 * pledge frame is a refresh trigger, not a ledger — it carries the
 * band, never the exact amount and never the message. Hub leaders of
 * the receiving hub and platform admins keep the exact rows through
 * the authenticated summary, which is the surface the hub-leader
 * dashboard was built on.
 */
export type GriotPledgeAmountBand =
  | "under_100"
  | "100_to_499"
  | "500_to_999"
  | "1000_to_4999"
  | "5000_plus";

export function griotPledgeAmountBand(
  amount: number | string | null | undefined,
): GriotPledgeAmountBand | null {
  const value = typeof amount === "string" ? Number(amount) : amount;
  if (value == null || !Number.isFinite(value) || value < 0) return null;
  if (value < 100) return "under_100";
  if (value < 500) return "100_to_499";
  if (value < 1000) return "500_to_999";
  if (value < 5000) return "1000_to_4999";
  return "5000_plus";
}

type GriotPledgeRow = {
  amount?: number | string | null;
  message?: string | null;
  pledged_by?: number | null;
  [key: string]: unknown;
};

export function serializeGriotPledgePublic<T extends GriotPledgeRow>(
  pledge: T,
): Omit<T, "amount" | "message" | "pledged_by"> & {
  amount_band: GriotPledgeAmountBand | null;
} {
  const {
    amount: _amount,
    message: _message,
    pledged_by: _pledgedBy,
    ...rest
  } = pledge;
  return {
    ...rest,
    amount_band: griotPledgeAmountBand(pledge.amount),
  } as Omit<T, "amount" | "message" | "pledged_by"> & {
    amount_band: GriotPledgeAmountBand | null;
  };
}

export function serializeGriotPledgeForViewer<T extends GriotPledgeRow>(
  pledge: T,
  privileged: boolean,
): T | ReturnType<typeof serializeGriotPledgePublic<T>> {
  return privileged ? pledge : serializeGriotPledgePublic(pledge);
}

/** Exact amounts survive only in aggregate outside hub leadership. */
export function griotPledgeAggregate(rows: readonly GriotPledgeRow[]): {
  pledge_count: number;
  total_amount: number;
} {
  let total = 0;
  for (const row of rows) {
    const value = typeof row.amount === "string" ? Number(row.amount) : row.amount;
    if (value != null && Number.isFinite(value)) total += value;
  }
  return {
    pledge_count: rows.length,
    total_amount: Math.round(total * 100) / 100,
  };
}
