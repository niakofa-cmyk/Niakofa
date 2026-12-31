// Stripe charge-dispute (chargeback) handling — P3 release state machine,
// payment panel item 5 (2026-12-30).
//
// Until now the Stripe webhook had NO charge.dispute handler at all: a
// chargeback on a Pay Now or Pay It Forward charge left the
// payment_transactions row in state "completed", so the completion funding
// gate (which counts only completed rows as confirmed funding) kept
// treating clawed-back money as secured, and a helper wallet credited on
// payment_intent.succeeded kept funds Stripe was debiting back.
//
// Policy (adopted payout package, 2026-12-30): "disputes pause only the
// disputed amount". This module therefore mirrors the charge.refunded
// discipline exactly:
//   - amount_disputed is a cumulative watermark (migration 0212); dispute
//     created/updated events carry the current disputed total, so retries
//     and amount changes apply only the delta — never double-hold.
//   - While a dispute is open the row leaves state "completed" for
//     "disputed", which automatically removes it from every
//     confirmed-funding count that keys on state "completed".
//   - The disputed delta is held back from wherever the success credit
//     landed: the helper's benevolence wallet, or the Community Pool
//     ledger when the pool fronted the request AND the payment is a Pay
//     It Forward repayment (the repayment replenished the pool). Tips
//     ALWAYS credit the helper wallet on Stripe success (stripe.ts tip
//     claim), even on pool-fronted requests — a tip hold must never
//     debit the pool (audit follow-up to PR #113).
//   - A dispute WON restores pledge_paid capped at pledge_amount: the
//     create-side decrement is clamped at zero, so an uncapped restore
//     could credit the pledge beyond what was ever pledged.
//     Wallet debits are NOT capped at zero — a helper who already cashed
//     out carries an explicit negative balance (refund debt), and
//     wallet/cashout rejects negative balances until earnings repay it.
//   - charge.dispute.closed "won" restores the hold in full and recomputes
//     the row state from the refund watermark; "lost" makes the hold
//     permanent (no money moves — it was already held) and a full loss
//     marks the row "failed".

import {
  db,
  paymentTransactionsTable,
  usersTable,
  requestsTable,
  transactionsTable,
  communityPoolLedgerTable,
} from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { logger } from "./logger";
import { roundMoney, wasRequestFronted } from "./community-pool";

function toCents(dollars: number): number {
  return Math.round(dollars * 100);
}

function sanitizeCents(cents: number): number {
  return Number.isFinite(cents) && cents > 0 ? Math.round(cents) : 0;
}

/** Pure: newly disputed cents to hold — never negative, never re-holds. */
export function disputeHoldDeltaCents(priorDisputedCents: number, nextDisputedCents: number): number {
  return Math.max(0, sanitizeCents(nextDisputedCents) - sanitizeCents(priorDisputedCents));
}

/** Pure: state while a dispute is open. A fully refunded row stays failed. */
export function disputeStateAfterCreated(currentState: string): string {
  return currentState === "failed" ? "failed" : "disputed";
}

/** Pure: state after a dispute is WON, recomputed from the refund watermark. */
export function disputeStateAfterWon(amountDollars: number, refundedDollars: number): string {
  if (amountDollars > 0 && refundedDollars >= amountDollars) return "failed";
  if (refundedDollars > 0) return "disputed";
  return "completed";
}

/**
 * Pure: does the dispute hold come out of the Community Pool ledger?
 * Only a Pay It Forward repayment on a pool-fronted request replenished
 * the pool; every other credit (tips included) landed in the helper's
 * benevolence wallet.
 */
export function disputeHoldFromPool(paymentType: string, fronted: boolean): boolean {
  return paymentType === "pay_it_forward" && fronted;
}

/** Pure: state after a dispute is LOST. A full loss fails the payment. */
export function disputeStateAfterLost(currentState: string, fullyDisputed: boolean): string {
  if (fullyDisputed) return "failed";
  return currentState === "failed" ? "failed" : "disputed";
}

export interface ChargeDisputeParams {
  stripePaymentIntentId: string;
  stripeChargeId: string;
  disputeId: string;
  /** Current total disputed amount on the charge, in cents. */
  disputeAmountCents: number;
}

export interface ChargeDisputeOutcome {
  matched: boolean;
  applied: boolean;
  /** Dollars newly held (created) or restored (closed-won). */
  amount: number;
}

/**
 * Apply charge.dispute.created / charge.dispute.updated: record the
 * disputed-amount watermark and hold the newly disputed delta back from
 * the helper wallet or the pool. Idempotent across webhook retries.
 */
export async function applyChargeDisputeCreated(params: ChargeDisputeParams): Promise<ChargeDisputeOutcome> {
  const { stripePaymentIntentId: piId, stripeChargeId, disputeId } = params;
  const disputedCents = sanitizeCents(params.disputeAmountCents);

  return db.transaction(async (tx): Promise<ChargeDisputeOutcome> => {
    const [existing] = await tx
      .select()
      .from(paymentTransactionsTable)
      .where(eq(paymentTransactionsTable.stripe_payment_intent_id, piId))
      .limit(1);

    if (!existing) return { matched: false, applied: false, amount: 0 };

    const priorCents = toCents(existing.amount_disputed ?? 0);
    const deltaCents = disputeHoldDeltaCents(priorCents, disputedCents);
    if (deltaCents <= 0) return { matched: true, applied: false, amount: 0 };
    const delta = deltaCents / 100;

    const [updated] = await tx
      .update(paymentTransactionsTable)
      .set({
        amount_disputed: disputedCents / 100,
        state: disputeStateAfterCreated(existing.state),
        updated_at: new Date(),
      })
      .where(and(
        eq(paymentTransactionsTable.id, existing.id),
        sql`${paymentTransactionsTable.amount_disputed} < ${disputedCents / 100}`,
      ))
      .returning();
    if (!updated) return { matched: true, applied: false, amount: 0 };

    // Hold the delta back from wherever the Stripe success credit landed —
    // same condition as the charge.refunded reversal: Pay It Forward
    // repayments and tips credit the helper's wallet on success.
    if (
      existing.helper_id &&
      (existing.payment_type === "pay_it_forward" || existing.payment_type === "tip")
    ) {
      const fronted = disputeHoldFromPool(
        existing.payment_type,
        existing.payment_type === "pay_it_forward"
          ? await wasRequestFronted(existing.request_id)
          : false,
      );
      if (!fronted) {
        // Do not cap at zero: an already-cashed-out credit becomes an
        // explicit dispute debt (see header) until later earnings repay it.
        await tx
          .update(usersTable)
          .set({ benevolence_wallet: sql`${usersTable.benevolence_wallet} - ${delta}` })
          .where(eq(usersTable.id, existing.helper_id));

        await tx
          .insert(transactionsTable)
          .values({
            user_id: existing.helper_id,
            request_id: existing.request_id,
            type: existing.payment_type === "tip" ? "tip_disputed" : "goodwill",
            amount: -delta,
            description: `Stripe dispute held helper wallet credit (${piId})`,
            idempotency_key: `stripe-dispute:${piId}:${disputedCents}`,
            metadata: {
              kind: "stripe_payment_dispute_hold",
              payment_intent_id: piId,
              charge_id: stripeChargeId,
              dispute_id: disputeId,
              disputed_cents: disputedCents,
            },
          })
          .onConflictDoNothing();
      } else {
        const [frontLedger] = await tx
          .select({
            community_id: communityPoolLedgerTable.community_id,
            hub_id: communityPoolLedgerTable.hub_id,
          })
          .from(communityPoolLedgerTable)
          .where(and(
            eq(communityPoolLedgerTable.request_id, existing.request_id),
            eq(communityPoolLedgerTable.entry_type, "helper_front"),
          ))
          .limit(1);
        if (!frontLedger || (frontLedger.community_id == null && frontLedger.hub_id == null)) {
          throw new Error(`Dispute for pool-fronted request ${existing.request_id} is missing a fund scope`);
        }
        await tx
          .insert(communityPoolLedgerTable)
          .values({
            entry_type: "pledge_repayment",
            amount: -delta,
            request_id: existing.request_id,
            user_id: existing.requester_id ?? null,
            community_id: frontLedger.community_id,
            hub_id: frontLedger.hub_id,
            stripe_payment_intent_id: `dispute:${stripeChargeId}:${disputedCents}`,
            notes: "Dispute held from pool (Stripe charge.dispute.created)",
          })
          .onConflictDoNothing();
      }
    }

    if (existing.payment_type === "pay_it_forward" && existing.request_id) {
      await tx
        .update(requestsTable)
        .set({
          pledge_paid: sql`GREATEST(
            0,
            COALESCE(${requestsTable.pledge_paid}, 0) - ${delta}
          )`,
        })
        .where(eq(requestsTable.id, existing.request_id));
    }

    logger.warn(
      { request_id: existing.request_id, pi: piId, dispute_id: disputeId, held: delta, cumulative_disputed: disputedCents / 100 },
      "Stripe charge disputed — payment marked disputed, disputed amount held",
    );
    return { matched: true, applied: true, amount: delta };
  });
}

export interface ChargeDisputeClosedParams extends ChargeDisputeParams {
  /** Stripe dispute status at close: "won" | "lost" | anything else. */
  status: string;
}

/**
 * Apply charge.dispute.closed. "won" restores the held amount in full and
 * recomputes the row state; "lost" leaves the hold in place permanently
 * and fails a fully disputed payment. Any other status is a no-op.
 */
export async function applyChargeDisputeClosed(params: ChargeDisputeClosedParams): Promise<ChargeDisputeOutcome> {
  const { stripePaymentIntentId: piId, stripeChargeId, disputeId, status } = params;
  if (status !== "won" && status !== "lost") {
    return { matched: false, applied: false, amount: 0 };
  }

  return db.transaction(async (tx): Promise<ChargeDisputeOutcome> => {
    const [existing] = await tx
      .select()
      .from(paymentTransactionsTable)
      .where(eq(paymentTransactionsTable.stripe_payment_intent_id, piId))
      .limit(1);

    if (!existing) return { matched: false, applied: false, amount: 0 };

    const heldCents = toCents(existing.amount_disputed ?? 0);
    if (heldCents <= 0) return { matched: true, applied: false, amount: 0 };
    const held = heldCents / 100;

    if (status === "lost") {
      const fullyDisputed = existing.amount > 0 && heldCents >= toCents(existing.amount);
      const [updated] = await tx
        .update(paymentTransactionsTable)
        .set({
          state: disputeStateAfterLost(existing.state, fullyDisputed),
          updated_at: new Date(),
        })
        .where(and(
          eq(paymentTransactionsTable.id, existing.id),
          sql`${paymentTransactionsTable.amount_disputed} > 0`,
        ))
        .returning();
      if (!updated) return { matched: true, applied: false, amount: 0 };
      // No money moves: the hold taken at dispute creation is now final.
      logger.warn(
        { request_id: existing.request_id, pi: piId, dispute_id: disputeId, lost: held },
        "Stripe dispute LOST — held amount is final, payment state updated",
      );
      return { matched: true, applied: true, amount: held };
    }

    // Won: restore the hold in full.
    const [updated] = await tx
      .update(paymentTransactionsTable)
      .set({
        amount_disputed: 0,
        state: disputeStateAfterWon(existing.amount, existing.amount_refunded ?? 0),
        updated_at: new Date(),
      })
      .where(and(
        eq(paymentTransactionsTable.id, existing.id),
        sql`${paymentTransactionsTable.amount_disputed} > 0`,
      ))
      .returning();
    if (!updated) return { matched: true, applied: false, amount: 0 };

    if (
      existing.helper_id &&
      (existing.payment_type === "pay_it_forward" || existing.payment_type === "tip")
    ) {
      const fronted = disputeHoldFromPool(
        existing.payment_type,
        existing.payment_type === "pay_it_forward"
          ? await wasRequestFronted(existing.request_id)
          : false,
      );
      if (!fronted) {
        await tx
          .update(usersTable)
          .set({ benevolence_wallet: sql`${usersTable.benevolence_wallet} + ${held}` })
          .where(eq(usersTable.id, existing.helper_id));

        await tx
          .insert(transactionsTable)
          .values({
            user_id: existing.helper_id,
            request_id: existing.request_id,
            type: existing.payment_type === "tip" ? "tip_dispute_won" : "goodwill",
            amount: held,
            description: `Stripe dispute won — held wallet credit restored (${piId})`,
            idempotency_key: `stripe-dispute-won:${piId}:${heldCents}`,
            metadata: {
              kind: "stripe_payment_dispute_restored",
              payment_intent_id: piId,
              charge_id: stripeChargeId,
              dispute_id: disputeId,
              disputed_cents: heldCents,
            },
          })
          .onConflictDoNothing();
      } else {
        const [frontLedger] = await tx
          .select({
            community_id: communityPoolLedgerTable.community_id,
            hub_id: communityPoolLedgerTable.hub_id,
          })
          .from(communityPoolLedgerTable)
          .where(and(
            eq(communityPoolLedgerTable.request_id, existing.request_id),
            eq(communityPoolLedgerTable.entry_type, "helper_front"),
          ))
          .limit(1);
        if (!frontLedger || (frontLedger.community_id == null && frontLedger.hub_id == null)) {
          throw new Error(`Dispute-win for pool-fronted request ${existing.request_id} is missing a fund scope`);
        }
        await tx
          .insert(communityPoolLedgerTable)
          .values({
            entry_type: "pledge_repayment",
            amount: held,
            request_id: existing.request_id,
            user_id: existing.requester_id ?? null,
            community_id: frontLedger.community_id,
            hub_id: frontLedger.hub_id,
            stripe_payment_intent_id: `dispute-won:${stripeChargeId}:${heldCents}`,
            notes: "Dispute won — hold restored to pool (Stripe charge.dispute.closed)",
          })
          .onConflictDoNothing();
      }
    }

    if (existing.payment_type === "pay_it_forward" && existing.request_id) {
      await tx
        .update(requestsTable)
        .set({
          // Cap at pledge_amount: the create-side decrement was clamped
          // at zero, so restoring the full hold uncapped could push
          // pledge_paid past the pledged total. Null pledge_amount
          // (legacy rows) falls back to the uncapped sum.
          pledge_paid: sql`LEAST(
            COALESCE(${requestsTable.pledge_paid}, 0) + ${held},
            COALESCE(${requestsTable.pledge_amount}, COALESCE(${requestsTable.pledge_paid}, 0) + ${held})
          )`,
        })
        .where(eq(requestsTable.id, existing.request_id));
    }

    logger.info(
      { request_id: existing.request_id, pi: piId, dispute_id: disputeId, restored: held },
      "Stripe dispute WON — held amount restored",
    );
    return { matched: true, applied: true, amount: roundMoney(held) };
  });
}
