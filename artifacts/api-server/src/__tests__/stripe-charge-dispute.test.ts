/**
 * Stripe charge-dispute (chargeback) webhook handling tests.
 *
 * Verifies lib/stripe-charge-dispute.ts (P3, payment panel item 5):
 *   - dispute created holds ONLY the newly disputed delta (cumulative
 *     watermark — retries and amount decreases never double-hold),
 *   - the payment row leaves state "completed" for "disputed" so
 *     confirmed-funding gates stop counting clawed-back money,
 *   - the hold lands on the helper wallet, or on the pool ledger when the
 *     pool fronted the request,
 *   - dispute closed "won" restores the hold and recomputes state,
 *   - dispute closed "lost" makes the hold final (full loss → "failed"),
 *   - unmatched payment intents and no-op retries change nothing.
 *
 * Runs under Jest native ESM (jest.unstable_mockModule), same pattern as
 * community-pool-wage.test.ts.
 */
import { jest, describe, it, expect, beforeAll, beforeEach } from "@jest/globals";

const frontedMock = jest.fn<() => Promise<boolean>>();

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
    limit: jest.fn(),
    returning: jest.fn(),
    transaction: jest.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => cb(mockDb)),
    then: jest.fn().mockImplementation((resolve: unknown, reject: unknown) =>
      Promise.resolve([]).then(resolve, reject)
    ),
  };
  (mockDb.limit as jest.Mock).mockImplementation(() => Promise.resolve([]));
  (mockDb.returning as jest.Mock).mockImplementation(() => Promise.resolve([]));
  return {
    db: mockDb,
    paymentTransactionsTable: {
      id: "id", stripe_payment_intent_id: "stripe_payment_intent_id",
      amount_disputed: "amount_disputed", amount_refunded: "amount_refunded",
      request_id: "request_id",
    },
    usersTable: { id: "id", benevolence_wallet: "benevolence_wallet" },
    requestsTable: { id: "id", pledge_paid: "pledge_paid", pledge_amount: "pledge_amount" },
    transactionsTable: { id: "id" },
    communityPoolLedgerTable: {
      id: "id", request_id: "request_id", entry_type: "entry_type",
      community_id: "community_id", hub_id: "hub_id",
    },
  };
});

jest.unstable_mockModule("drizzle-orm", () => ({
  eq: jest.fn((...args: unknown[]) => ({ eq: args })),
  and: jest.fn((...args: unknown[]) => ({ and: args })),
  sql: jest.fn((strings: TemplateStringsArray, ...vals: unknown[]) => ({ strings, vals })),
}));

jest.unstable_mockModule("../lib/community-pool.js", () => ({
  roundMoney: (n: number) => Math.round(n * 100) / 100,
  wasRequestFronted: frontedMock,
}));

jest.unstable_mockModule("../lib/logger.js", () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

type MockDb = Record<string, jest.Mock>;
interface DisputeOutcome { matched: boolean; applied: boolean; amount: number }
let db: MockDb;
let applyChargeDisputeCreated: (p: { stripePaymentIntentId: string; stripeChargeId: string; disputeId: string; disputeAmountCents: number }) => Promise<DisputeOutcome>;
let applyChargeDisputeClosed: (p: { stripePaymentIntentId: string; stripeChargeId: string; disputeId: string; disputeAmountCents: number; status: string }) => Promise<DisputeOutcome>;
let disputeHoldDeltaCents: (prior: number, next: number) => number;
let disputeStateAfterCreated: (state: string) => string;
let disputeStateAfterWon: (amount: number, refunded: number) => string;
let disputeStateAfterLost: (state: string, fully: boolean) => string;
let disputeHoldFromPool: (paymentType: string, fronted: boolean) => boolean;

const baseRow = {
  id: 7,
  request_id: 42,
  helper_id: 11,
  requester_id: 3,
  amount: 20,
  amount_refunded: 0,
  amount_disputed: 0,
  state: "completed",
  payment_type: "pay_it_forward",
  stripe_payment_intent_id: "pi_123",
};

beforeAll(async () => {
  ({ db } = await import("@workspace/db") as unknown as { db: MockDb });
  ({
    applyChargeDisputeCreated,
    applyChargeDisputeClosed,
    disputeHoldDeltaCents,
    disputeStateAfterCreated,
    disputeStateAfterWon,
    disputeStateAfterLost,
    disputeHoldFromPool,
  } = await import("../lib/stripe-charge-dispute.js"));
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
  (db.transaction as jest.Mock).mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) => cb(db));
  frontedMock.mockResolvedValue(false);
});

/** Queue the rows successive .limit(1) selects resolve with. */
function queueLimits(...results: unknown[][]) {
  const queue = [...results];
  (db.limit as jest.Mock).mockImplementation(() => Promise.resolve(queue.shift() ?? []));
}

function setCalls(): Record<string, unknown>[] {
  return (db.set as jest.Mock).mock.calls.map((c) => c[0] as Record<string, unknown>);
}
function insertValues(): Record<string, unknown>[] {
  return (db.values as jest.Mock).mock.calls.map((c) => c[0] as Record<string, unknown>);
}

describe("pure dispute math", () => {
  it("holds only the delta above the prior watermark", () => {
    expect(disputeHoldDeltaCents(0, 2000)).toBe(2000);
    expect(disputeHoldDeltaCents(1200, 2000)).toBe(800);
    expect(disputeHoldDeltaCents(2000, 2000)).toBe(0);
    expect(disputeHoldDeltaCents(2000, 1500)).toBe(0);
    expect(disputeHoldDeltaCents(-5, Number.NaN)).toBe(0);
  });

  it("pool hold scope: only Pay It Forward repayments on fronted requests", () => {
    expect(disputeHoldFromPool("pay_it_forward", true)).toBe(true);
    expect(disputeHoldFromPool("pay_it_forward", false)).toBe(false);
    // Tips credit the helper wallet on success even when the pool
    // fronted the request — a tip hold must never debit the pool.
    expect(disputeHoldFromPool("tip", true)).toBe(false);
    expect(disputeHoldFromPool("tip", false)).toBe(false);
    expect(disputeHoldFromPool("immediate", true)).toBe(false);
  });

  it("state transitions follow the adopted dispute policy", () => {
    expect(disputeStateAfterCreated("completed")).toBe("disputed");
    expect(disputeStateAfterCreated("failed")).toBe("failed");
    expect(disputeStateAfterWon(20, 0)).toBe("completed");
    expect(disputeStateAfterWon(20, 5)).toBe("disputed");
    expect(disputeStateAfterWon(20, 20)).toBe("failed");
    expect(disputeStateAfterLost("disputed", true)).toBe("failed");
    expect(disputeStateAfterLost("disputed", false)).toBe("disputed");
  });
});

describe("applyChargeDisputeCreated", () => {
  it("holds the full disputed amount from the helper wallet on first dispute", async () => {
    queueLimits([baseRow]);
    (db.returning as jest.Mock).mockImplementation(() => Promise.resolve([{ ...baseRow, amount_disputed: 20, state: "disputed" }]));

    const out = await applyChargeDisputeCreated({
      stripePaymentIntentId: "pi_123", stripeChargeId: "ch_1", disputeId: "dp_1", disputeAmountCents: 2000,
    });

    expect(out).toEqual({ matched: true, applied: true, amount: 20 });
    const sets = setCalls();
    expect(sets[0]).toMatchObject({ amount_disputed: 20, state: "disputed" });
    const values = insertValues();
    expect(values).toHaveLength(1);
    expect(values[0]).toMatchObject({
      user_id: 11, amount: -20, type: "goodwill",
      idempotency_key: "stripe-dispute:pi_123:2000",
    });
    // pledge_paid is reduced by the held delta (requester owes it again
    // unless the dispute is won).
    expect(sets.some((s) => "pledge_paid" in s)).toBe(true);
  });

  it("holds only the increase when a dispute amount grows", async () => {
    queueLimits([{ ...baseRow, amount_disputed: 12 }]);
    (db.returning as jest.Mock).mockImplementation(() => Promise.resolve([{ ...baseRow, amount_disputed: 20 }]));

    const out = await applyChargeDisputeCreated({
      stripePaymentIntentId: "pi_123", stripeChargeId: "ch_1", disputeId: "dp_1", disputeAmountCents: 2000,
    });

    expect(out).toEqual({ matched: true, applied: true, amount: 8 });
    expect(insertValues()[0]).toMatchObject({ amount: -8, idempotency_key: "stripe-dispute:pi_123:2000" });
  });

  it("is a no-op on webhook retry with the same disputed total", async () => {
    queueLimits([{ ...baseRow, amount_disputed: 20 }]);

    const out = await applyChargeDisputeCreated({
      stripePaymentIntentId: "pi_123", stripeChargeId: "ch_1", disputeId: "dp_1", disputeAmountCents: 2000,
    });

    expect(out).toEqual({ matched: true, applied: false, amount: 0 });
    expect((db.update as jest.Mock).mock.calls).toHaveLength(0);
    expect(insertValues()).toHaveLength(0);
  });

  it("reports unmatched when no payment transaction carries the intent", async () => {
    queueLimits([]);
    const out = await applyChargeDisputeCreated({
      stripePaymentIntentId: "pi_other", stripeChargeId: "ch_9", disputeId: "dp_9", disputeAmountCents: 500,
    });
    expect(out).toEqual({ matched: false, applied: false, amount: 0 });
  });

  it("holds from the pool ledger when the pool fronted the request", async () => {
    frontedMock.mockResolvedValue(true);
    queueLimits([baseRow], [{ community_id: 5, hub_id: null }]);
    (db.returning as jest.Mock).mockImplementation(() => Promise.resolve([{ ...baseRow, amount_disputed: 20 }]));

    const out = await applyChargeDisputeCreated({
      stripePaymentIntentId: "pi_123", stripeChargeId: "ch_1", disputeId: "dp_1", disputeAmountCents: 2000,
    });

    expect(out.applied).toBe(true);
    const values = insertValues();
    expect(values).toHaveLength(1);
    expect(values[0]).toMatchObject({
      entry_type: "pledge_repayment", amount: -20, community_id: 5,
      stripe_payment_intent_id: "dispute:ch_1:2000",
    });
  });

  it("holds a TIP from the helper wallet even when the pool fronted the request", async () => {
    frontedMock.mockResolvedValue(true);
    queueLimits([{ ...baseRow, payment_type: "tip" }]);
    (db.returning as jest.Mock).mockImplementation(() => Promise.resolve([{ ...baseRow, amount_disputed: 20 }]));

    const out = await applyChargeDisputeCreated({
      stripePaymentIntentId: "pi_123", stripeChargeId: "ch_1", disputeId: "dp_1", disputeAmountCents: 2000,
    });

    expect(out.applied).toBe(true);
    const values = insertValues();
    expect(values).toHaveLength(1);
    expect(values[0]).toMatchObject({ user_id: 11, amount: -20, type: "tip_disputed" });
  });

  it("marks an immediate payment disputed without touching any wallet", async () => {
    queueLimits([{ ...baseRow, payment_type: "immediate" }]);
    (db.returning as jest.Mock).mockImplementation(() => Promise.resolve([{ ...baseRow, amount_disputed: 20, state: "disputed" }]));

    const out = await applyChargeDisputeCreated({
      stripePaymentIntentId: "pi_123", stripeChargeId: "ch_1", disputeId: "dp_1", disputeAmountCents: 2000,
    });

    expect(out).toEqual({ matched: true, applied: true, amount: 20 });
    expect(setCalls()[0]).toMatchObject({ amount_disputed: 20, state: "disputed" });
    expect(insertValues()).toHaveLength(0);
  });
});

describe("applyChargeDisputeClosed", () => {
  it("won: restores the held amount to the helper wallet and completes the row", async () => {
    queueLimits([{ ...baseRow, amount_disputed: 20, state: "disputed" }]);
    (db.returning as jest.Mock).mockImplementation(() => Promise.resolve([{ ...baseRow, amount_disputed: 0, state: "completed" }]));

    const out = await applyChargeDisputeClosed({
      stripePaymentIntentId: "pi_123", stripeChargeId: "ch_1", disputeId: "dp_1",
      disputeAmountCents: 2000, status: "won",
    });

    expect(out).toEqual({ matched: true, applied: true, amount: 20 });
    expect(setCalls()[0]).toMatchObject({ amount_disputed: 0, state: "completed" });
    expect(insertValues()[0]).toMatchObject({
      user_id: 11, amount: 20, type: "goodwill",
      idempotency_key: "stripe-dispute-won:pi_123:2000",
    });
    // The pledge_paid restore is capped at pledge_amount (LEAST), so a
    // clamped create-side decrement can never be over-restored.
    const pledgeSet = setCalls().find((s) => "pledge_paid" in s);
    expect(JSON.stringify(pledgeSet)).toContain("LEAST");
  });

  it("won: restores a TIP to the helper wallet even when the pool fronted the request", async () => {
    frontedMock.mockResolvedValue(true);
    queueLimits([{ ...baseRow, payment_type: "tip", amount_disputed: 20, state: "disputed" }]);
    (db.returning as jest.Mock).mockImplementation(() => Promise.resolve([{ ...baseRow, amount_disputed: 0, state: "completed" }]));

    const out = await applyChargeDisputeClosed({
      stripePaymentIntentId: "pi_123", stripeChargeId: "ch_1", disputeId: "dp_1",
      disputeAmountCents: 2000, status: "won",
    });

    expect(out.applied).toBe(true);
    const values = insertValues();
    expect(values).toHaveLength(1);
    expect(values[0]).toMatchObject({ user_id: 11, amount: 20, type: "tip_dispute_won" });
  });

  it("lost: full dispute fails the payment and moves no money", async () => {
    queueLimits([{ ...baseRow, amount_disputed: 20, state: "disputed" }]);
    (db.returning as jest.Mock).mockImplementation(() => Promise.resolve([{ ...baseRow, state: "failed" }]));

    const out = await applyChargeDisputeClosed({
      stripePaymentIntentId: "pi_123", stripeChargeId: "ch_1", disputeId: "dp_1",
      disputeAmountCents: 2000, status: "lost",
    });

    expect(out).toEqual({ matched: true, applied: true, amount: 20 });
    expect(setCalls()[0]).toMatchObject({ state: "failed" });
    expect(insertValues()).toHaveLength(0);
  });

  it("lost: partial dispute stays disputed", async () => {
    queueLimits([{ ...baseRow, amount_disputed: 8, state: "disputed" }]);
    (db.returning as jest.Mock).mockImplementation(() => Promise.resolve([{ ...baseRow, state: "disputed" }]));

    const out = await applyChargeDisputeClosed({
      stripePaymentIntentId: "pi_123", stripeChargeId: "ch_1", disputeId: "dp_1",
      disputeAmountCents: 800, status: "lost",
    });

    expect(out.applied).toBe(true);
    expect(setCalls()[0]).toMatchObject({ state: "disputed" });
  });

  it("ignores non-final statuses and rows with nothing held", async () => {
    const out1 = await applyChargeDisputeClosed({
      stripePaymentIntentId: "pi_123", stripeChargeId: "ch_1", disputeId: "dp_1",
      disputeAmountCents: 2000, status: "needs_response",
    });
    expect(out1.applied).toBe(false);

    queueLimits([{ ...baseRow, amount_disputed: 0 }]);
    const out2 = await applyChargeDisputeClosed({
      stripePaymentIntentId: "pi_123", stripeChargeId: "ch_1", disputeId: "dp_1",
      disputeAmountCents: 2000, status: "won",
    });
    expect(out2).toEqual({ matched: true, applied: false, amount: 0 });
  });
});
