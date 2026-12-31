/**
 * Payout P3 panel item 4 — payout-onboarding gate at claim time.
 *
 * A Pay Now ("immediate") request pays its helper ONLY through a Stripe
 * Connect transfer at completion (routes/requests.ts completion path).
 * Before this gate, a helper with no payout account — or one whose
 * payouts were not enabled — could claim a paid job, complete it, and
 * the transfer silently skipped (warn log only; the retry enqueue also
 * requires an account id, so nothing ever recovered it). The helper did
 * the work and could not be paid.
 *
 * The gate therefore applies at CLAIM, the last point where refusing
 * costs nobody work: claiming a paid Pay Now request requires a Stripe
 * account row with an account id and payouts_enabled = true.
 *
 * Scope is deliberately narrow:
 *   - pay_it_forward requests pay from the community pool into the
 *     helper's benevolence wallet, not via Stripe Connect — no gate.
 *   - goodwill requests carry no money — no gate.
 *   - immediate requests with no amount carry no payout — no gate.
 */

export type PayoutOnboardingStatus =
  | "not_required"
  | "ready"
  | "no_account"
  | "payouts_disabled"
  | "missing_account_id";

export interface PayoutOnboardingGate {
  required: boolean;
  allowed: boolean;
  status: PayoutOnboardingStatus;
  /** What the helper still needs, when the gate blocks. */
  missing: string | null;
}

export interface PayoutAccountSnapshot {
  stripe_account_id: string | null | undefined;
  payouts_enabled: boolean | null | undefined;
}

export function evaluatePayoutOnboardingGate(args: {
  paymentType: string | null | undefined;
  amount: number | null | undefined;
  stripeAccount: PayoutAccountSnapshot | null | undefined;
}): PayoutOnboardingGate {
  const amount = args.amount ?? 0;
  if (args.paymentType !== "immediate" || !(amount > 0)) {
    return { required: false, allowed: true, status: "not_required", missing: null };
  }
  const acct = args.stripeAccount;
  if (!acct) {
    return {
      required: true,
      allowed: false,
      status: "no_account",
      missing: "set up your payout account",
    };
  }
  if (!acct.stripe_account_id) {
    return {
      required: true,
      allowed: false,
      status: "missing_account_id",
      missing: "finish setting up your payout account",
    };
  }
  if (!acct.payouts_enabled) {
    return {
      required: true,
      allowed: false,
      status: "payouts_disabled",
      missing: "finish payout onboarding so payouts are enabled",
    };
  }
  return { required: true, allowed: true, status: "ready", missing: null };
}
