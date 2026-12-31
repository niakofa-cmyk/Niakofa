/**
 * Hold / restore a Community Pool contribution when Stripe disputes
 * (chargebacks) the contribution charge — follow-up to PR #113.
 *
 * payment_transactions rows cover request payments and tips, but pool
 * contributions are recorded only in community_pool_financial_events +
 * community_pool_ledger, so applyChargeDisputeCreated/Closed reported
 * them "unmatched" and no-oped: the pool kept counting money Stripe was
 * clawing back as spendable balance.
 *
 * This mirrors lib/pool-contribution-refund.ts (the refund path):
 *   - The ledger stores the settled NET amount, so a dispute holds net,
 *     proportional to the disputed share of the gross charge — never a
 *     guessed fee figure.
 *   - Holds are cumulative and idempotent: dispute created/updated
 *     events carry the current disputed total, and prior holds are
 *     summed from the ledger itself (`dispute:` adjustment entries), so
 *     retries and amount increases apply only the new delta.
 *   - A dispute WON restores the full held net (positive `dispute-won:`
 *     adjustment); a dispute LOST makes the hold final (no money moves)
 *     and a full loss marks the financial event settlement "failed".
 *   - Government-budget contributions are auto-held ONLY with a
 *     Stripe-verified principal: like the refund path, their net hold
 *     requires the exact Balance Transaction breakdown, which a dispute
 *     webhook does not carry. The caller fetches it
 *     (getStripeDisputeNetBreakdown) and passes verifiedPrincipalCents;
 *     without it, government receipts return matched-but-unapplied so
 *     the caller can log them for reconciliation instead of silently
 *     dropping them. With it, the hold is the receipt's verified net
 *     scaled by the verified debited principal — deterministic
 *     arithmetic on Stripe-verified figures, never a fee guess (the
 *     dispute fee is a platform cost and is never held from the pool).
 *   - The contributor's wallet-history row mirrors the ledger hold at
 *     gross proportion (same formula as the refund path) and is skipped
 *     for government budgets, whose receipts belong to the sponsor
 *     entity, not the staff member who initiated the PaymentIntent.
 */
import { and, eq, sql } from "drizzle-orm";
import {
  db,
  communityPoolLedgerTable,
  communityPoolFinancialEventsTable,
  transactionsTable,
} from "@workspace/db";
import { logger } from "./logger";

function roundMoney(dollars: number): number {
  return Math.round(dollars * 100) / 100;
}

function sanitizeCents(cents: number): number {
  return Number.isFinite(cents) && cents > 0 ? Math.round(cents) : 0;
}

/**
 * Pure: net cents that SHOULD be held for a cumulative disputed total —
 * the net amount scaled by the disputed share of the gross charge,
 * capped at the full net.
 */
export function poolDisputeDesiredHoldCents(
  netAmountCents: number,
  grossAmountCents: number,
  disputedCents: number,
): number {
  const net = sanitizeCents(netAmountCents);
  const gross = sanitizeCents(grossAmountCents);
  const disputed = sanitizeCents(disputedCents);
  if (net <= 0 || gross <= 0 || disputed <= 0) return 0;
  return Math.round(net * Math.min(1, disputed / gross));
}

/** Pure: newly holdable cents — never negative, never re-holds. */
export function poolDisputeHoldDeltaCents(priorHeldCents: number, desiredHoldCents: number): number {
  return Math.max(0, sanitizeCents(desiredHoldCents) - sanitizeCents(priorHeldCents));
}

export interface PoolContributionDisputeParams {
  stripePaymentIntentId: string;
  stripeChargeId: string;
  disputeId: string;
  /** Current total disputed amount on the charge, in cents. */
  disputeAmountCents: number;
  /**
   * Government-budget receipts only: the disputed principal Stripe
   * actually debited, verified from the dispute's Balance Transactions
   * (getStripeDisputeNetBreakdown). Required before a government
   * receipt may be auto-held; omit it and the receipt defers to manual
   * reconciliation exactly as before.
   */
  verifiedPrincipalCents?: number;
}

export interface PoolContributionDisputeOutcome {
  matched: boolean;
  applied: boolean;
  /** Dollars newly held (created) or restored / made final (closed). */
  amount: number;
  /** True when the contribution is a government-budget receipt whose
   *  exact-net reversal is deferred to reconciliation. */
  deferredExactNet: boolean;
  /** Total net cents held for this contribution after the call
   *  (0 after a won restore; the final held total after a loss). The
   *  webhook mirrors this onto the government receipt row so the
   *  allocation gate stops counting disputed money as usable. */
  cumulativeHeldCents: number;
}

const NOT_MATCHED: PoolContributionDisputeOutcome = {
  matched: false, applied: false, amount: 0, deferredExactNet: false, cumulativeHeldCents: 0,
};

/**
 * Sum the net dispute position for one contribution from the ledger:
 * `dispute:` adjustments are negative holds, `dispute-won:` adjustments
 * are positive restores; the held amount is the negated signed sum.
 */
async function priorDisputeHeldCents(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  stripePaymentIntentId: string,
): Promise<number> {
  const [row] = await tx
    .select({
      total: sql<number>`COALESCE(SUM(${communityPoolLedgerTable.amount}), 0)::float8`,
    })
    .from(communityPoolLedgerTable)
    .where(
      and(
        eq(communityPoolLedgerTable.entry_type, "adjustment"),
        sql`split_part(${communityPoolLedgerTable.stripe_payment_intent_id}, ':', 2) = ${stripePaymentIntentId}`,
        sql`split_part(${communityPoolLedgerTable.stripe_payment_intent_id}, ':', 1) IN ('dispute', 'dispute-won')`,
      ),
    );
  return Math.max(0, Math.round(-Number(row?.total ?? 0) * 100));
}

async function loadContributionScope(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  ledgerId: number,
): Promise<{ government_sponsor_id: number | null; government_budget_id: number | null }> {
  const [scope] = await tx
    .select({
      government_sponsor_id: communityPoolLedgerTable.government_sponsor_id,
      government_budget_id: communityPoolLedgerTable.government_budget_id,
    })
    .from(communityPoolLedgerTable)
    .where(eq(communityPoolLedgerTable.id, ledgerId))
    .limit(1);
  return {
    government_sponsor_id: scope?.government_sponsor_id ?? null,
    government_budget_id: scope?.government_budget_id ?? null,
  };
}

/**
 * Apply charge.dispute.created / charge.dispute.updated for a pool
 * contribution: hold the newly disputed net delta out of the pool
 * ledger. Idempotent across webhook retries.
 */
export async function applyPoolContributionDisputeCreated(
  params: PoolContributionDisputeParams,
): Promise<PoolContributionDisputeOutcome> {
  const { stripePaymentIntentId: piId, stripeChargeId, disputeId } = params;
  const disputedCents = sanitizeCents(params.disputeAmountCents);
  if (disputedCents <= 0) return NOT_MATCHED;

  return db.transaction(async (tx): Promise<PoolContributionDisputeOutcome> => {
    // Serialize dispute events for one contribution (mirrors the refund
    // path) so concurrent partial-dispute updates cannot double-hold.
    await tx.execute(sql`
      SELECT id
      FROM community_pool_financial_events
      WHERE stripe_payment_intent_id = ${piId}
      FOR UPDATE
    `);

    const [event] = await tx
      .select()
      .from(communityPoolFinancialEventsTable)
      .where(eq(communityPoolFinancialEventsTable.stripe_payment_intent_id, piId))
      .limit(1);
    if (!event) return NOT_MATCHED;

    const scope = await loadContributionScope(tx, event.community_pool_ledger_id);
    const isGovernment = scope.government_budget_id != null;
    if (isGovernment && params.verifiedPrincipalCents == null) {
      logger.warn(
        { pi: piId, dispute_id: disputeId },
        "Pool contribution dispute on a government-budget receipt — exact-net hold deferred to reconciliation",
      );
      return { matched: true, applied: false, amount: 0, deferredExactNet: true, cumulativeHeldCents: 0 };
    }

    // Government receipts hold against the Balance-Transaction-verified
    // debited principal; member contributions against the webhook's
    // disputed total. Both scale the settled net by the disputed share
    // of the verified gross charge.
    const basisCents = isGovernment
      ? sanitizeCents(params.verifiedPrincipalCents ?? 0)
      : disputedCents;
    const desiredCents = poolDisputeDesiredHoldCents(event.net_amount_cents, event.gross_amount_cents, basisCents);
    const priorCents = await priorDisputeHeldCents(tx, piId);
    const deltaCents = poolDisputeHoldDeltaCents(priorCents, desiredCents);
    if (deltaCents <= 0) {
      return {
        matched: true, applied: false, amount: 0, deferredExactNet: false,
        cumulativeHeldCents: Math.max(priorCents, desiredCents),
      };
    }
    const delta = deltaCents / 100;

    const holdKey = `dispute:${piId}:${disputeId}:${disputedCents}`;
    const [hold] = await tx
      .insert(communityPoolLedgerTable)
      .values({
        entry_type: "adjustment",
        amount: -delta,
        user_id: event.user_id,
        community_id: event.community_id,
        government_sponsor_id: scope.government_sponsor_id,
        government_budget_id: scope.government_budget_id,
        stripe_payment_intent_id: holdKey,
        notes: `Dispute held from pool contribution PI ${piId} (net_cents=${deltaCents})`,
      })
      .onConflictDoNothing()
      .returning({ id: communityPoolLedgerTable.id });
    if (!hold) {
      return {
        matched: true, applied: false, amount: 0, deferredExactNet: false,
        cumulativeHeldCents: priorCents,
      };
    }

    if (event.user_id != null && !isGovernment) {
      await tx
        .insert(transactionsTable)
        .values({
          user_id: event.user_id,
          type: "pool_contribution",
          amount: -roundMoney((event.gross_amount_cents * deltaCents / Math.max(event.net_amount_cents, 1)) / 100),
          description: `Community Pool contribution disputed — held (PaymentIntent ${piId})`,
          related_pool_ledger_id: event.community_pool_ledger_id,
          related_financial_event_id: event.id,
          metadata: {
            kind: "pool_contribution_dispute_hold",
            original_payment_intent_id: piId,
            charge_id: stripeChargeId,
            dispute_id: disputeId,
            disputed_cents: disputedCents,
            net_held_cents: deltaCents,
          },
          idempotency_key: `pool_contrib_dispute:${holdKey}`,
        })
        .onConflictDoNothing();
    }

    logger.warn(
      { pi: piId, dispute_id: disputeId, held: delta, cumulative_disputed: disputedCents / 100 },
      "Stripe dispute on pool contribution — disputed net held from pool ledger",
    );
    return {
      matched: true, applied: true, amount: delta, deferredExactNet: false,
      cumulativeHeldCents: priorCents + deltaCents,
    };
  });
}

export interface PoolContributionDisputeClosedParams extends PoolContributionDisputeParams {
  /** Stripe dispute status at close: "won" | "lost" | anything else. */
  status: string;
}

/**
 * Apply charge.dispute.closed for a pool contribution. "won" restores
 * the held net in full; "lost" leaves the hold in place permanently and
 * fails the financial event on a full loss. Other statuses no-op.
 */
export async function applyPoolContributionDisputeClosed(
  params: PoolContributionDisputeClosedParams,
): Promise<PoolContributionDisputeOutcome> {
  const { stripePaymentIntentId: piId, stripeChargeId, disputeId, status } = params;
  if (status !== "won" && status !== "lost") return NOT_MATCHED;

  return db.transaction(async (tx): Promise<PoolContributionDisputeOutcome> => {
    await tx.execute(sql`
      SELECT id
      FROM community_pool_financial_events
      WHERE stripe_payment_intent_id = ${piId}
      FOR UPDATE
    `);

    const [event] = await tx
      .select()
      .from(communityPoolFinancialEventsTable)
      .where(eq(communityPoolFinancialEventsTable.stripe_payment_intent_id, piId))
      .limit(1);
    if (!event) return NOT_MATCHED;

    const scope = await loadContributionScope(tx, event.community_pool_ledger_id);
    const isGovernment = scope.government_budget_id != null;

    const heldCents = await priorDisputeHeldCents(tx, piId);
    if (heldCents <= 0) {
      // Nothing was auto-held. For a government receipt that means the
      // creation hold deferred (no verified breakdown), so the close
      // defers too; a member contribution with no hold is a plain no-op.
      return {
        matched: true, applied: false, amount: 0,
        deferredExactNet: isGovernment, cumulativeHeldCents: 0,
      };
    }
    const held = heldCents / 100;

    if (status === "lost") {
      const fullyDisputed = sanitizeCents(params.disputeAmountCents) >= sanitizeCents(event.gross_amount_cents)
        && sanitizeCents(event.gross_amount_cents) > 0;
      if (fullyDisputed) {
        await tx
          .update(communityPoolFinancialEventsTable)
          .set({ settlement_status: "failed", updated_at: new Date() })
          .where(eq(communityPoolFinancialEventsTable.id, event.id));
      }
      // No money moves: the hold taken at dispute creation is now final.
      logger.warn(
        { pi: piId, dispute_id: disputeId, lost: held },
        "Stripe dispute on pool contribution LOST — held net is final",
      );
      return {
        matched: true, applied: true, amount: held, deferredExactNet: false,
        cumulativeHeldCents: heldCents,
      };
    }

    // Won: restore the hold in full.
    const restoreKey = `dispute-won:${piId}:${disputeId}:${heldCents}`;
    const [restore] = await tx
      .insert(communityPoolLedgerTable)
      .values({
        entry_type: "adjustment",
        amount: held,
        user_id: event.user_id,
        community_id: event.community_id,
        government_sponsor_id: scope.government_sponsor_id,
        government_budget_id: scope.government_budget_id,
        stripe_payment_intent_id: restoreKey,
        notes: `Dispute won — hold restored to pool contribution PI ${piId} (net_cents=${heldCents})`,
      })
      .onConflictDoNothing()
      .returning({ id: communityPoolLedgerTable.id });
    if (!restore) {
      return {
        matched: true, applied: false, amount: 0, deferredExactNet: false,
        cumulativeHeldCents: heldCents,
      };
    }

    if (event.user_id != null && !isGovernment) {
      await tx
        .insert(transactionsTable)
        .values({
          user_id: event.user_id,
          type: "pool_contribution",
          amount: roundMoney((event.gross_amount_cents * heldCents / Math.max(event.net_amount_cents, 1)) / 100),
          description: `Community Pool contribution dispute won — hold restored (PaymentIntent ${piId})`,
          related_pool_ledger_id: event.community_pool_ledger_id,
          related_financial_event_id: event.id,
          metadata: {
            kind: "pool_contribution_dispute_restored",
            original_payment_intent_id: piId,
            charge_id: stripeChargeId,
            dispute_id: disputeId,
            net_restored_cents: heldCents,
          },
          idempotency_key: `pool_contrib_dispute_won:${restoreKey}`,
        })
        .onConflictDoNothing();
    }

    logger.info(
      { pi: piId, dispute_id: disputeId, restored: held },
      "Stripe dispute on pool contribution WON — held net restored to pool ledger",
    );
    return {
      matched: true, applied: true, amount: held, deferredExactNet: false,
      cumulativeHeldCents: 0,
    };
  });
}
