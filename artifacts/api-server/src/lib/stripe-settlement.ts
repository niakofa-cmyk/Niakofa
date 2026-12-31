import type Stripe from "stripe";

export type PoolSettlementStatus = "pending" | "available" | "paid_out" | "failed";

export interface StripeSettlementBreakdown {
  stripePaymentIntentId: string;
  stripeChargeId: string;
  stripeBalanceTransactionId: string;
  stripeClimateTransactionId: string | null;
  grossAmountCents: number;
  stripeFeeCents: number;
  netAfterStripeFeeCents: number;
  climateContributionCents: number;
  netAmountCents: number;
  currency: string;
  settlementStatus: PoolSettlementStatus;
  availableOn: Date | null;
  stripeLivemode: boolean;
}

export interface StripeRefundNetBreakdown {
  amountRefundedCents: number;
  netRefundedCents: number;
  complete: boolean;
}

export interface StripeDisputeNetBreakdown {
  disputeAmountCents: number;
  /** Gross principal Stripe actually debited for the dispute (sum of the
   *  dispute Balance Transactions' amounts, absolute). Excludes the
   *  dispute fee, which is a platform cost, never pool principal. */
  principalDebitedCents: number;
  feeCents: number;
  /** Total cash debited (principal + dispute fee) per the Balance
   *  Transactions' net fields. */
  netDebitedCents: number;
  /** True only when every debit Balance Transaction was readable and
   *  the debited principal reconciles exactly with the dispute amount. */
  complete: boolean;
}

function asId(value: string | Stripe.Charge | Stripe.BalanceTransaction | null | undefined): string | null {
  return typeof value === "string" ? value : value?.id ?? null;
}

/**
 * Read authoritative Stripe settlement values. Fees must come from the
 * Balance Transaction; never estimate them with 2.9% + $0.30.
 */
export async function getStripeSettlementBreakdown(
  stripe: Stripe,
  paymentIntent: Stripe.PaymentIntent,
  options?: {
    climateContributionCents?: number;
    climateTransactionId?: string | null;
  },
): Promise<StripeSettlementBreakdown> {
  const chargeId = asId(paymentIntent.latest_charge);
  if (!chargeId) throw new Error(`PaymentIntent ${paymentIntent.id} has no charge`);

  const charge = typeof paymentIntent.latest_charge === "object" && paymentIntent.latest_charge
    ? paymentIntent.latest_charge
    : await stripe.charges.retrieve(chargeId);
  const balanceTransactionId = asId(charge.balance_transaction);
  if (!balanceTransactionId) throw new Error(`Charge ${charge.id} has no balance transaction`);

  const balanceTransaction = await stripe.balanceTransactions.retrieve(balanceTransactionId);
  if (balanceTransaction.currency !== paymentIntent.currency) {
    throw new Error("Stripe balance transaction currency does not match PaymentIntent");
  }

  const grossAmountCents = paymentIntent.amount_received || paymentIntent.amount;
  const stripeFeeCents = balanceTransaction.fee;
  const netAfterStripeFeeCents = balanceTransaction.net;
  if (
    !Number.isInteger(grossAmountCents) ||
    grossAmountCents <= 0 ||
    !Number.isInteger(stripeFeeCents) ||
    stripeFeeCents < 0 ||
    !Number.isInteger(netAfterStripeFeeCents) ||
    netAfterStripeFeeCents < 0
  ) {
    throw new Error(`Stripe returned invalid settlement amounts for PaymentIntent ${paymentIntent.id}`);
  }
  if (typeof balanceTransaction.amount === "number" && balanceTransaction.amount !== grossAmountCents) {
    throw new Error(`Stripe gross amount does not match the charge balance transaction for PaymentIntent ${paymentIntent.id}`);
  }
  if (grossAmountCents - stripeFeeCents !== netAfterStripeFeeCents) {
    throw new Error(`Stripe gross, fee, and net amounts do not reconcile for PaymentIntent ${paymentIntent.id}`);
  }

  const requestedClimateTransactionId = options?.climateTransactionId?.trim() || null;
  const requestedClimateContributionCents = options?.climateContributionCents ?? 0;
  if (
    !Number.isInteger(requestedClimateContributionCents) ||
    requestedClimateContributionCents < 0
  ) {
    throw new Error(`Stripe Climate contribution amount is invalid for PaymentIntent ${paymentIntent.id}`);
  }
  let climateContributionCents = requestedClimateContributionCents;
  if (requestedClimateTransactionId) {
    if (requestedClimateTransactionId === balanceTransaction.id) {
      throw new Error("Stripe Climate transaction must differ from the payment balance transaction");
    }
    const climateTransaction = await stripe.balanceTransactions.retrieve(requestedClimateTransactionId);
    if (climateTransaction.currency !== balanceTransaction.currency) {
      throw new Error("Stripe Climate balance transaction currency does not match the payment");
    }
    if (!Number.isInteger(climateTransaction.net) || climateTransaction.net >= 0) {
      throw new Error("Stripe Climate balance transaction has an invalid deduction");
    }
    const climateNetCents = Math.abs(climateTransaction.net);
    if (climateContributionCents > 0 && climateContributionCents !== climateNetCents) {
      throw new Error("Stripe Climate metadata amount does not match the balance transaction");
    }
    climateContributionCents = climateNetCents;
  }
  const netAmountCents = netAfterStripeFeeCents - climateContributionCents;
  if (netAmountCents < 0) {
    throw new Error(`Settlement deductions exceed gross amount for PaymentIntent ${paymentIntent.id}`);
  }

  const settlementStatus: PoolSettlementStatus =
    balanceTransaction.status === "available" ? "available" : "pending";

  return {
    stripePaymentIntentId: paymentIntent.id,
    stripeChargeId: charge.id,
    stripeBalanceTransactionId: balanceTransaction.id,
    stripeClimateTransactionId: requestedClimateTransactionId,
    grossAmountCents,
    stripeFeeCents,
    netAfterStripeFeeCents,
    climateContributionCents,
    netAmountCents,
    currency: balanceTransaction.currency,
    settlementStatus,
    availableOn: balanceTransaction.available_on
      ? new Date(balanceTransaction.available_on * 1000)
      : null,
    stripeLivemode: Boolean(paymentIntent.livemode),
  };
}

/**
 * Reconcile refund impact from each refund's actual Stripe Balance Transaction.
 * A proportional estimate is not safe for receipts because fees and reversals
 * can differ from the gross refund amount.
 */
export async function getStripeRefundNetBreakdown(
  stripe: Stripe,
  chargeId: string,
): Promise<StripeRefundNetBreakdown> {
  const charge = await stripe.charges.retrieve(chargeId);
  if (!Number.isInteger(charge.amount_refunded) || charge.amount_refunded < 0) {
    throw new Error(`Stripe returned an invalid refunded amount for Charge ${chargeId}`);
  }

  let startingAfter: string | undefined;
  let successfulRefundCents = 0;
  let netRefundedCents = 0;
  let complete = true;
  while (true) {
    const page = await stripe.refunds.list({
      charge: chargeId,
      limit: 100,
      expand: ["data.balance_transaction"],
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    for (const refund of page.data) {
      if (refund.status === "failed" || refund.status === "canceled") continue;
      if (refund.status !== "succeeded") {
        complete = false;
        continue;
      }
      successfulRefundCents += refund.amount;
      let balanceTransaction = refund.balance_transaction;
      if (typeof balanceTransaction === "string") {
        balanceTransaction = await stripe.balanceTransactions.retrieve(balanceTransaction);
      }
      if (!balanceTransaction) {
        complete = false;
        continue;
      }
      if (
        balanceTransaction.currency !== refund.currency ||
        !Number.isInteger(balanceTransaction.net) ||
        balanceTransaction.net > 0
      ) {
        throw new Error(`Stripe returned an invalid refund Balance Transaction for Refund ${refund.id}`);
      }
      netRefundedCents += Math.abs(balanceTransaction.net);
    }
    if (!page.has_more || page.data.length === 0) break;
    startingAfter = page.data[page.data.length - 1]!.id;
  }

  if (successfulRefundCents !== charge.amount_refunded) complete = false;
  return {
    amountRefundedCents: charge.amount_refunded,
    netRefundedCents,
    complete,
  };
}

/**
 * Reconcile a dispute's impact from its actual Stripe Balance
 * Transactions. A dispute webhook carries only the disputed gross
 * amount; government-budget receipts may not be held on that say-so
 * (PR #123 deferred them for exactly this reason), so the debited
 * principal is verified here against Stripe's own ledger records.
 * The dispute fee rides in the same Balance Transactions' fee fields;
 * it is reported separately and never counted as pool principal.
 */
export async function getStripeDisputeNetBreakdown(
  stripe: Stripe,
  disputeId: string,
): Promise<StripeDisputeNetBreakdown> {
  const dispute = await stripe.disputes.retrieve(disputeId, {
    expand: ["balance_transactions"],
  });
  if (!Number.isInteger(dispute.amount) || dispute.amount < 0) {
    throw new Error(`Stripe returned an invalid dispute amount for Dispute ${disputeId}`);
  }

  let principalDebitedCents = 0;
  let feeCents = 0;
  let netDebitedCents = 0;
  let debitCount = 0;
  let complete = true;
  const balanceTransactions = dispute.balance_transactions ?? [];
  for (const entry of balanceTransactions) {
    let balanceTransaction: Stripe.BalanceTransaction | null =
      typeof entry === "string" ? null : entry;
    if (typeof entry === "string") {
      balanceTransaction = await stripe.balanceTransactions.retrieve(entry);
    }
    if (!balanceTransaction) {
      complete = false;
      continue;
    }
    if (
      balanceTransaction.currency !== dispute.currency ||
      !Number.isInteger(balanceTransaction.amount) ||
      !Number.isInteger(balanceTransaction.fee) ||
      !Number.isInteger(balanceTransaction.net)
    ) {
      throw new Error(`Stripe returned an invalid dispute Balance Transaction for Dispute ${disputeId}`);
    }
    // Only the dispute debit moves pool money. Reversal/credit entries
    // (a dispute closed in the payer's favor is handled at close time)
    // and unrelated adjustments are not debits.
    if (balanceTransaction.amount >= 0) continue;
    debitCount += 1;
    principalDebitedCents += Math.abs(balanceTransaction.amount);
    feeCents += balanceTransaction.fee;
    netDebitedCents += Math.abs(balanceTransaction.net);
  }

  if (debitCount === 0) complete = false;
  if (principalDebitedCents !== dispute.amount) complete = false;
  return {
    disputeAmountCents: dispute.amount,
    principalDebitedCents,
    feeCents,
    netDebitedCents,
    complete,
  };
}