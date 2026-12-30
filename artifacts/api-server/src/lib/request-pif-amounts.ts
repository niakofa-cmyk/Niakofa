import { resolveRequestPaymentType, type RequestPaymentType } from "./request-payment-type";

export interface PifAmountPair {
  pay_it_forward_amount: number | null;
  pledge_amount: number | null;
}

/**
 * Pay It Forward split-brain guard.
 *
 * Two columns describe a PIF request's money, and different subsystems read
 * different ones:
 *   - pay_it_forward_amount — the amount the Community Pool fronts the helper
 *     at completion. The funded-reserve gate at creation, the in-flight
 *     commitment sums, and the completion front all key off this column.
 *   - pledge_amount — the requester's repayment obligation. The pledge
 *     lifecycle (active/defaulted, wallet repayment, soft cap) keys off it.
 *
 * The request form collects the PIF amount ONLY as pledge_amount (the
 * pay_it_forward_amount input is shown for Pay Now), so without this
 * normalization a UI-created PIF request stored pay_it_forward_amount = null:
 * it skipped the funded-reserve gate entirely, fronted $0 at completion, and
 * still accrued a repayment obligation for money that was never fronted. An
 * API caller sending both fields with different values got the same split.
 *
 * For pay_it_forward, the two amounts are one fact — the pool fronts exactly
 * what the requester pledges to repay — so creation stores the single
 * effective amount in both columns. pay_it_forward_amount wins when both are
 * supplied because it is the column the pool actually pays out. Other payment
 * types are returned unchanged (Pay Now uses pay_it_forward_amount as its
 * amount due; Goodwill has neither).
 */
export function resolvePifAmounts(
  paymentType: RequestPaymentType | null | undefined,
  payItForwardAmount: number | null | undefined,
  pledgeAmount: number | null | undefined,
): PifAmountPair {
  const pair: PifAmountPair = {
    pay_it_forward_amount: payItForwardAmount ?? null,
    pledge_amount: pledgeAmount ?? null,
  };
  if (resolveRequestPaymentType(paymentType) !== "pay_it_forward") return pair;
  const effective = pair.pay_it_forward_amount ?? pair.pledge_amount;
  return { pay_it_forward_amount: effective, pledge_amount: effective };
}
