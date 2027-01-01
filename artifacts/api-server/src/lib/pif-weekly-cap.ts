import { PIF_FRONT_CAP } from "./request-create-validation";

/**
 * Pay It Forward waterfall — per-requester weekly pool-draw cap
 * (adopted 2026-12-30, payment redesign item 3; the per-requester
 * weekly pool-draw cap also appears in the adopted P2 caps package).
 *
 * The per-request cap ($30, PIF_FRONT_CAP) limits extraction per job,
 * but on its own it does not stop
 * repeat small-job draining: a requester who completes and repays
 * quickly could cycle front after front through the revolving
 * reserve. The weekly cap bounds the total the pool fronts for one
 * requester over a rolling 7-day window. (The one-outstanding-front
 * rule that once limited concurrency retired under §11 item 3 — the
 * free model never conditions posting on repayment; this cap bounds
 * the fund's exposure, not the neighbor.)
 *
 * Cap derivation: the adopted package fixes the per-request number
 * ($30) but no weekly figure, so the weekly cap is derived as three
 * full per-request fronts — PIF_WEEKLY_FRONT_CAP = 3 × $30 = $90 per
 * rolling 7 days. That allows a genuinely busy week of neighbor help
 * while making serial draining arithmetically bounded. Flagged to
 * DeAndre as a derived number, open for amendment like the low-band
 * half-cap in pif-pool-health-throttle.ts.
 *
 * What counts toward the window: every PIF request the requester
 * created inside the window with a positive effective front, EXCEPT
 * cancelled requests — a cancelled request's commitment is released
 * and no money ever moves, so it never drew on the pool. In-flight,
 * completed (repaid or not), and any other non-cancelled status all
 * count: the front was committed at broadcast whether or not the
 * pledge has since been repaid.
 *
 * This is a creation-time governance cap on POST /requests, like the
 * other waterfall slices. $0 PIF posts carry no front and are never
 * counted or blocked; Pay Now and Goodwill are not fronts.
 */

export const PIF_WEEKLY_WINDOW_DAYS = 7;

/** Max total fronted per requester per rolling 7 days: 3 × the $30 per-request cap. */
export const PIF_WEEKLY_FRONT_CAP = PIF_FRONT_CAP * 3;

const CENT_EPSILON = 0.001;

export interface PifWeeklyFrontRow {
  status: string;
  pay_it_forward_amount: number | null;
  pledge_amount: number | null;
  created_at: Date | string;
}

function effectiveFront(row: PifWeeklyFrontRow): number {
  // resolvePifAmounts stores one amount in both columns for PIF, but
  // legacy rows may carry only one of them — take whichever is set.
  return row.pay_it_forward_amount ?? row.pledge_amount ?? 0;
}

function rowTimeMs(row: PifWeeklyFrontRow): number {
  const t =
    row.created_at instanceof Date ? row.created_at.getTime() : Date.parse(row.created_at);
  return Number.isFinite(t) ? t : 0;
}

/** Total fronted for a requester inside the rolling window ending at `now`. */
export function sumPifFrontsInWindow(
  rows: readonly PifWeeklyFrontRow[],
  now: Date,
): number {
  const windowStart = now.getTime() - PIF_WEEKLY_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  let total = 0;
  for (const row of rows) {
    if (row.status === "cancelled") continue;
    const front = effectiveFront(row);
    if (front <= 0) continue;
    const t = rowTimeMs(row);
    if (t < windowStart || t > now.getTime()) continue;
    total += front;
  }
  return Math.round(total * 100) / 100;
}

export interface PifWeeklyCapVerdict {
  allowed: boolean;
  /** Total already fronted inside the window, before the new front. */
  fronted_in_window: number;
  /** The weekly cap the verdict was judged against. */
  weekly_cap: number;
}

/**
 * Judge a new front against the weekly cap: allowed when the amount
 * already fronted in the window plus the new front stays within
 * PIF_WEEKLY_FRONT_CAP (a $0 front is always allowed).
 */
export function evaluatePifWeeklyCap(params: {
  front: number;
  frontedInWindow: number;
}): PifWeeklyCapVerdict {
  const fronted = Math.round(params.frontedInWindow * 100) / 100;
  return {
    allowed: fronted + params.front <= PIF_WEEKLY_FRONT_CAP + CENT_EPSILON,
    fronted_in_window: fronted,
    weekly_cap: PIF_WEEKLY_FRONT_CAP,
  };
}
