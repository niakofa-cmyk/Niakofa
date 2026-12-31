/**
 * Pool-contribution charge-dispute (chargeback) tests — follow-up to
 * PR #113.
 *
 * Verifies lib/pool-contribution-dispute.ts:
 *   - a dispute on a pool contribution (no payment_transactions row)
 *     holds the disputed NET share out of the pool ledger,
 *   - holds are cumulative/idempotent (prior holds summed from the
 *     ledger itself; retries never double-hold),
 *   - dispute won restores the held net, lost makes it final and a
 *     full loss fails the financial event,
 *   - government-budget contributions defer to exact-net
 *     reconciliation instead of guessing, and are held/restored once
 *     the caller passes a Balance-Transaction-verified principal,
 *   - unmatched payment intents change nothing.
 *
 * Runs under Jest native ESM (jest.unstable_mockModule), same pattern
 * as stripe-charge-dispute.test.ts.
 */
import { jest, describe, it, expect, beforeAll, beforeEach } from "@jest/globals";

jest.unstable_mockModule("@workspace/db", () => {
  const mockDb: Record<string, unknown> = {
    select: jest.fn().mockReturnThis(),
    update: jest.fn().mockReturnThis(),
    insert: jest.fn().mockReturnThis(),
    from: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    set: jest.fn().mockReturnThis(),
    values: jest.fn().mockReturnThis(),
    onConflictDoNothing: jest.fn().mockReturnThis(),
    execute: jest.fn().mockResolvedValue([]),
    limit: jest.fn(),
    returning: jest.fn(),
    transaction: jest.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => cb(mockDb)),
    then: jest.fn().mockImplementation((resolve: unknown, reject: unknown) =>
      Promise.resolve([{ total: 0 }]).then(resolve, reject)
    ),
  };
  (mockDb.limit as jest.Mock).mockImplementation(() => Promise.resolve([]));
  (mockDb.returning as jest.Mock).mockImplementation(() => Promise.resolve([{ id: 99 }]));
  return {
    db: mockDb,
    communityPoolLedgerTable: {
      id: "id", entry_type: "entry_type", amount: "amount",
      stripe_payment_intent_id: "stripe_payment_intent_id",
      government_sponsor_id: "government_sponsor_id",
      government_budget_id: "government_budget_id",
    },
    communityPoolFinancialEventsTable: { id: "id", stripe_payment_intent_id: "stripe_payment_intent_id" },
    transactionsTable: { id: "id" },
  };
});

jest.unstable_mockModule("drizzle-orm", () => ({
  eq: jest.fn((...args: unknown[]) => ({ eq: args })),
  and: jest.fn((...args: unknown[]) => ({ and: args })),
  sql: jest.fn((strings: TemplateStringsArray, ...vals: unknown[]) => ({ strings, vals })),
}));

jest.unstable_mockModule("../lib/logger.js", () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

type MockDb = Record<string, jest.Mock>;
interface Outcome { matched: boolean; applied: boolean; amount: number; deferredExactNet: boolean; cumulativeHeldCents: number }
let db: MockDb;
let applyPoolContributionDisputeCreated: (p: { stripePaymentIntentId: string; stripeChargeId: string; disputeId: string; disputeAmountCents: number; verifiedPrincipalCents?: number }) => Promise<Outcome>;
let applyPoolContributionDisputeClosed: (p: { stripePaymentIntentId: string; stripeChargeId: string; disputeId: string; disputeAmountCents: number; status: string }) => Promise<Outcome>;
let poolDisputeDesiredHoldCents: (net: number, gross: number, disputed: number) => number;
let poolDisputeHoldDeltaCents: (prior: number, desired: number) => number;

/** $100 gross contribution, $97 settled net in the pool. */
const eventRow = {
  id: 5,
  community_pool_ledger_id: 21,
  user_id: 9,
  community_id: 2,
  stripe_payment_intent_id: "pi_c",
  gross_amount_cents: 10000,
  net_amount_cents: 9700,
  settlement_status: "available",
};
const plainScope = [{ government_sponsor_id: null, government_budget_id: null }];
const govScope = [{ government_sponsor_id: 4, government_budget_id: 8 }];

beforeAll(async () => {
  ({ db } = await import("@workspace/db") as unknown as { db: MockDb });
  ({
    applyPoolContributionDisputeCreated,
    applyPoolContributionDisputeClosed,
    poolDisputeDesiredHoldCents,
    poolDisputeHoldDeltaCents,
  } = await import("../lib/pool-contribution-dispute.js"));
});

beforeEach(() => {
  jest.clearAllMocks();
  (db.select as jest.Mock).mockReturnThis();
  (db.update as jest.Mock).mockReturnThis();
  (db.insert as jest.Mock).mockReturnThis();
  (db.from as jest.Mock).mockReturnThis();
  (db.where as jest.Mock).mockReturnThis();
  (db.set as jest.Mock).mockReturnThis();
  (db.values as jest.Mock).mockReturnThis();
  (db.onConflictDoNothing as jest.Mock).mockReturnThis();
  (db.execute as jest.Mock).mockResolvedValue([]);
  (db.transaction as jest.Mock).mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => cb(db));
  (db.returning as jest.Mock).mockImplementation(() => Promise.resolve([{ id: 99 }]));
  setPriorSum(0);
});

/** Queue the rows successive .limit(1) selects resolve with (event, then scope). */
function queueLimits(...results: unknown[][]) {
  const queue = [...results];
  (db.limit as jest.Mock).mockImplementation(() => Promise.resolve(queue.shift() ?? []));
}

/** Set the signed ledger sum the prior-hold query resolves with. */
function setPriorSum(totalDollars: number) {
  (db.then as jest.Mock).mockImplementation((resolve: unknown, reject: unknown) =>
    Promise.resolve([{ total: totalDollars }]).then(resolve, reject)
  );
}

function insertValues(): Record<string, unknown>[] {
  return (db.values as jest.Mock).mock.calls.map((c) => c[0] as Record<string, unknown>);
}
function setCalls(): Record<string, unknown>[] {
  return (db.set as jest.Mock).mock.calls.map((c) => c[0] as Record<string, unknown>);
}

describe("pure pool dispute math", () => {
  it("scales the net hold by the disputed share of gross, capped at net", () => {
    expect(poolDisputeDesiredHoldCents(9700, 10000, 10000)).toBe(9700);
    expect(poolDisputeDesiredHoldCents(9700, 10000, 5000)).toBe(4850);
    expect(poolDisputeDesiredHoldCents(9700, 10000, 25000)).toBe(9700);
    expect(poolDisputeDesiredHoldCents(9700, 10000, 0)).toBe(0);
    expect(poolDisputeDesiredHoldCents(0, 10000, 5000)).toBe(0);
    expect(poolDisputeDesiredHoldCents(9700, 0, 5000)).toBe(0);
  });

  it("holds only the delta above prior holds", () => {
    expect(poolDisputeHoldDeltaCents(0, 9700)).toBe(9700);
    expect(poolDisputeHoldDeltaCents(4850, 9700)).toBe(4850);
    expect(poolDisputeHoldDeltaCents(9700, 9700)).toBe(0);
    expect(poolDisputeHoldDeltaCents(9700, 4850)).toBe(0);
  });
});

describe("applyPoolContributionDisputeCreated", () => {
  it("holds the full disputed net from the pool ledger on a full dispute", async () => {
    queueLimits([eventRow], plainScope);

    const out = await applyPoolContributionDisputeCreated({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1", disputeAmountCents: 10000,
    });

    expect(out).toEqual({ matched: true, applied: true, amount: 97, deferredExactNet: false, cumulativeHeldCents: 9700 });
    const values = insertValues();
    expect(values[0]).toMatchObject({
      entry_type: "adjustment", amount: -97, community_id: 2,
      stripe_payment_intent_id: "dispute:pi_c:dp_1:10000",
    });
    // Contributor history mirrors the hold at gross proportion.
    expect(values[1]).toMatchObject({ user_id: 9, type: "pool_contribution", amount: -100 });
  });

  it("holds only the increase when a dispute amount grows", async () => {
    queueLimits([eventRow], plainScope);
    setPriorSum(-48.5);

    const out = await applyPoolContributionDisputeCreated({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1", disputeAmountCents: 10000,
    });

    expect(out).toEqual({ matched: true, applied: true, amount: 48.5, deferredExactNet: false, cumulativeHeldCents: 9700 });
    expect(insertValues()[0]).toMatchObject({ amount: -48.5 });
  });

  it("is a no-op on webhook retry with the same disputed total", async () => {
    queueLimits([eventRow], plainScope);
    setPriorSum(-97);

    const out = await applyPoolContributionDisputeCreated({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1", disputeAmountCents: 10000,
    });

    expect(out).toEqual({ matched: true, applied: false, amount: 0, deferredExactNet: false, cumulativeHeldCents: 9700 });
    expect(insertValues()).toHaveLength(0);
  });

  it("defers government-budget contributions to exact-net reconciliation", async () => {
    queueLimits([eventRow], govScope);

    const out = await applyPoolContributionDisputeCreated({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1", disputeAmountCents: 10000,
    });

    expect(out).toEqual({ matched: true, applied: false, amount: 0, deferredExactNet: true, cumulativeHeldCents: 0 });
    expect(insertValues()).toHaveLength(0);
  });

  it("holds a government-budget receipt when the debited principal is Stripe-verified", async () => {
    queueLimits([eventRow], govScope);

    const out = await applyPoolContributionDisputeCreated({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1", disputeAmountCents: 10000,
      verifiedPrincipalCents: 10000,
    });

    expect(out).toEqual({ matched: true, applied: true, amount: 97, deferredExactNet: false, cumulativeHeldCents: 9700 });
    const values = insertValues();
    // Exactly one insert: the budget-tagged ledger hold. No wallet-history
    // row — the receipt belongs to the sponsor entity, not the staff user.
    expect(values).toHaveLength(1);
    expect(values[0]).toMatchObject({
      entry_type: "adjustment", amount: -97, community_id: 2,
      government_sponsor_id: 4, government_budget_id: 8,
      stripe_payment_intent_id: "dispute:pi_c:dp_1:10000",
    });
  });

  it("scales a government hold by the verified principal, not the webhook amount", async () => {
    queueLimits([eventRow], govScope);

    const out = await applyPoolContributionDisputeCreated({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1", disputeAmountCents: 10000,
      verifiedPrincipalCents: 5000,
    });

    expect(out).toEqual({ matched: true, applied: true, amount: 48.5, deferredExactNet: false, cumulativeHeldCents: 4850 });
    expect(insertValues()[0]).toMatchObject({ amount: -48.5, government_budget_id: 8 });
  });

  it("reports unmatched when no financial event carries the intent", async () => {
    queueLimits([]);
    const out = await applyPoolContributionDisputeCreated({
      stripePaymentIntentId: "pi_other", stripeChargeId: "ch_9", disputeId: "dp_9", disputeAmountCents: 500,
    });
    expect(out.matched).toBe(false);
    expect(insertValues()).toHaveLength(0);
  });
});

describe("applyPoolContributionDisputeClosed", () => {
  it("won: restores the held net to the pool ledger", async () => {
    queueLimits([eventRow], plainScope);
    setPriorSum(-97);

    const out = await applyPoolContributionDisputeClosed({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1",
      disputeAmountCents: 10000, status: "won",
    });

    expect(out).toEqual({ matched: true, applied: true, amount: 97, deferredExactNet: false, cumulativeHeldCents: 0 });
    const values = insertValues();
    expect(values[0]).toMatchObject({
      entry_type: "adjustment", amount: 97,
      stripe_payment_intent_id: "dispute-won:pi_c:dp_1:9700",
    });
    expect(values[1]).toMatchObject({ user_id: 9, type: "pool_contribution", amount: 100 });
  });

  it("won: restores a government-budget hold with no wallet-history row", async () => {
    queueLimits([eventRow], govScope);
    setPriorSum(-97);

    const out = await applyPoolContributionDisputeClosed({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1",
      disputeAmountCents: 10000, status: "won",
    });

    expect(out).toEqual({ matched: true, applied: true, amount: 97, deferredExactNet: false, cumulativeHeldCents: 0 });
    const values = insertValues();
    expect(values).toHaveLength(1);
    expect(values[0]).toMatchObject({
      entry_type: "adjustment", amount: 97, government_budget_id: 8,
      stripe_payment_intent_id: "dispute-won:pi_c:dp_1:9700",
    });
  });

  it("defers a government close when nothing was auto-held", async () => {
    queueLimits([eventRow], govScope);
    setPriorSum(0);

    const out = await applyPoolContributionDisputeClosed({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1",
      disputeAmountCents: 10000, status: "won",
    });

    expect(out).toEqual({ matched: true, applied: false, amount: 0, deferredExactNet: true, cumulativeHeldCents: 0 });
    expect(insertValues()).toHaveLength(0);
  });

  it("lost: full dispute fails the financial event and moves no money", async () => {
    queueLimits([eventRow], plainScope);
    setPriorSum(-97);

    const out = await applyPoolContributionDisputeClosed({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1",
      disputeAmountCents: 10000, status: "lost",
    });

    expect(out).toEqual({ matched: true, applied: true, amount: 97, deferredExactNet: false, cumulativeHeldCents: 9700 });
    expect(setCalls()[0]).toMatchObject({ settlement_status: "failed" });
    expect(insertValues()).toHaveLength(0);
  });

  it("lost: a full government-budget loss fails the event and keeps the hold final", async () => {
    queueLimits([eventRow], govScope);
    setPriorSum(-97);

    const out = await applyPoolContributionDisputeClosed({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1",
      disputeAmountCents: 10000, status: "lost",
    });

    expect(out).toEqual({ matched: true, applied: true, amount: 97, deferredExactNet: false, cumulativeHeldCents: 9700 });
    expect(setCalls()[0]).toMatchObject({ settlement_status: "failed" });
    expect(insertValues()).toHaveLength(0);
  });

  it("lost: partial dispute stays open (no settlement change, no money moves)", async () => {
    queueLimits([eventRow], plainScope);
    setPriorSum(-48.5);

    const out = await applyPoolContributionDisputeClosed({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1",
      disputeAmountCents: 5000, status: "lost",
    });

    expect(out.applied).toBe(true);
    expect(setCalls()).toHaveLength(0);
    expect(insertValues()).toHaveLength(0);
  });

  it("ignores non-final statuses and rows with nothing held", async () => {
    const out1 = await applyPoolContributionDisputeClosed({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1",
      disputeAmountCents: 10000, status: "needs_response",
    });
    expect(out1.applied).toBe(false);

    queueLimits([eventRow], plainScope);
    setPriorSum(0);
    const out2 = await applyPoolContributionDisputeClosed({
      stripePaymentIntentId: "pi_c", stripeChargeId: "ch_c", disputeId: "dp_1",
      disputeAmountCents: 10000, status: "won",
    });
    expect(out2).toEqual({ matched: true, applied: false, amount: 0, deferredExactNet: false, cumulativeHeldCents: 0 });
  });
});
