import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { calculateCancellationSettlement, checkNoShowEvidence, NO_SHOW_WAIT_MS } from "../lib/cancellation-policy";
import type * as SettlementMod from "../lib/cancellation-settlement";

const refundsCreate = jest.fn(async (params: Record<string, unknown>, opts: Record<string, unknown>) => ({
  id: "re_test_1", params, opts,
}));
const executeHelperPayout = jest.fn(async () => ({ id: "tr_test_1" }));
const payHelperFromPool = jest.fn(async () => "paid");
let storedRow: Record<string, unknown> | undefined;
let claimable = true;

let seenKeys = new Set<string>();
let paidRows: Array<{ id: number; amount: number; amount_refunded: number; stripe_payment_intent_id: string }> = [];
let stripeAccts: Array<{ stripe_account_id: string; payouts_enabled: boolean }> = [];
let settlementUpdates: Array<Record<string, unknown>> = [];

const db = {
  select: jest.fn((cols?: Record<string, unknown>) => ({
    from: () => ({
      where: () => {
        if (!cols) return { limit: async () => (storedRow ? [storedRow] : []) };
        if ("stripe_account_id" in cols) return { limit: async () => stripeAccts };
        if ("community_id" in cols) return { limit: async () => [{ community_id: 1 }] };
        return Promise.resolve(paidRows);
      },
    }),
  })),
  insert: jest.fn(() => ({
    values: (v: { settlement_key: string }) => ({
      onConflictDoNothing: () => ({
        returning: async () => {
          if (seenKeys.has(v.settlement_key)) return [];
          seenKeys.add(v.settlement_key);
          return [{ id: 101 }];
        },
      }),
    }),
  })),
  update: jest.fn(() => ({
    set: (v: Record<string, unknown>) => ({
      where: () => {
        settlementUpdates.push(v);
        const claim = v["status"] === "processing";
        const ok = !claim || claimable;
        if (claim) claimable = false;
        return Object.assign(Promise.resolve([]), { returning: async () => (ok ? [{ id: 101 }] : []) });
      },
    }),
  })),
};

jest.unstable_mockModule("@workspace/db", () => ({
  db,
  paymentTransactionsTable: {
    id: "id", request_id: "request_id", payment_type: "payment_type", state: "state",
    amount: "amount", amount_refunded: "amount_refunded",
    stripe_payment_intent_id: "stripe_payment_intent_id", stripe_transfer_id: "stripe_transfer_id",
  },
  requestCancellationSettlementsTable: { id: "id" },
  stripeAccountsTable: { user_id: "user_id", stripe_account_id: "stripe_account_id", payouts_enabled: "payouts_enabled" },
  usersTable: { id: "id", community_id: "community_id" },
  requestsTable: { id: "id" },
}));
jest.unstable_mockModule("drizzle-orm", () => ({ and: jest.fn(), eq: jest.fn(), isNotNull: jest.fn(), isNull: jest.fn() }));
jest.unstable_mockModule("../lib/payout-service", () => ({ executeHelperPayout }));
jest.unstable_mockModule("../lib/community-pool", () => ({ payHelperFromPool }));
jest.unstable_mockModule("../lib/logger", () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

let settleRequestCancellation: typeof SettlementMod.settleRequestCancellation;
let resolveHeldSettlement: typeof SettlementMod.resolveHeldSettlement;
beforeAll(async () => { ({ settleRequestCancellation, resolveHeldSettlement } = await import("../lib/cancellation-settlement")); });
beforeEach(() => {
  process.env["CANCELLATION_FEES_ENABLED"] = "true";
  storedRow = undefined;
  claimable = true;
  seenKeys = new Set();
  paidRows = [{ id: 1, amount: 40, amount_refunded: 0, stripe_payment_intent_id: "pi_40" }];
  stripeAccts = [{ stripe_account_id: "acct_h1", payouts_enabled: true }];
  settlementUpdates = [];
  refundsCreate.mockClear();
  executeHelperPayout.mockClear();
  payHelperFromPool.mockClear();
});

const base = { paymentType: "immediate" as const, urgency: "medium", grossCents: 4000, fundedCents: 4000, status: "open", hasHelper: false };

describe("calculateCancellationSettlement", () => {
  it("requester cancels at each stage according to approved schedule", () => {
    expect(calculateCancellationSettlement({ ...base, actor: "requester" }))
      .toMatchObject({ stage: "before_claim", requesterRefundCents: 4000, helperPayoutCents: 0 });
    expect(calculateCancellationSettlement({ ...base, actor: "requester", status: "en_route", hasHelper: true, verifiedExpenseCents: 800 }))
      .toMatchObject({ stage: "after_claim_before_arrival", requesterRefundCents: 4000, helperPayoutCents: 400 }); // min($8, 10%=$4, $10)
    expect(calculateCancellationSettlement({ ...base, grossCents: 20000, fundedCents: 20000, actor: "requester", status: "en_route", hasHelper: true, verifiedExpenseCents: 1500 }))
      .toMatchObject({ helperPayoutCents: 1000, requesterRefundCents: 20000 }); // capped at $10
    expect(calculateCancellationSettlement({ ...base, actor: "requester", status: "arrived", hasHelper: true, arrivedAt: new Date() }))
      .toMatchObject({ stage: "after_arrival_before_work", helperPayoutCents: 1000, requesterRefundCents: 3000 }); // 25% of $40
    expect(calculateCancellationSettlement({ ...base, grossCents: 10000, fundedCents: 10000, actor: "requester", status: "arrived", hasHelper: true, arrivedAt: new Date() }))
      .toMatchObject({ helperPayoutCents: 1500, requesterRefundCents: 8500 }); // capped at $15
    expect(calculateCancellationSettlement({ ...base, actor: "requester", status: "arrived", hasHelper: true, arrivedAt: new Date(), workStartedAt: new Date(), completedShare: 0.5 }))
      .toMatchObject({ stage: "after_work_started", helperPayoutCents: 2000, requesterRefundCents: 2000 });
  });

  it("helper cancels and no-show evidence rules", () => {
    expect(calculateCancellationSettlement({ ...base, actor: "helper", status: "en_route", hasHelper: true }))
      .toMatchObject({ requesterRefundCents: 4000, helperPayoutCents: 0 });
    expect(calculateCancellationSettlement({ ...base, actor: "helper", status: "arrived", hasHelper: true, arrivedAt: new Date(), verifiedExpenseCents: 300 }))
      .toMatchObject({ requesterRefundCents: 4000, helperPayoutCents: 0 });
    expect(calculateCancellationSettlement({ ...base, actor: "helper", status: "arrived", hasHelper: true, arrivedAt: new Date(), verifiedExpenseCents: 300, expenseApproved: true }))
      .toMatchObject({ requesterRefundCents: 4000, helperPayoutCents: 300 });
    expect(calculateCancellationSettlement({ ...base, actor: "helper", status: "arrived", hasHelper: true, arrivedAt: new Date(), workStartedAt: new Date(), completedShare: 0.25 }))
      .toMatchObject({ helperPayoutCents: 1000, requesterRefundCents: 3000 });

    const arrivedAt = new Date("2026-12-26T12:00:00Z");
    expect(checkNoShowEvidence({ arrivedAt, noShowNotifiedAt: null, now: new Date(arrivedAt.getTime() + NO_SHOW_WAIT_MS) }).ok).toBe(false);
    expect(checkNoShowEvidence({ arrivedAt, noShowNotifiedAt: arrivedAt, now: new Date(arrivedAt.getTime() + NO_SHOW_WAIT_MS - 1) }).ok).toBe(false);
    expect(calculateCancellationSettlement({
      ...base, grossCents: 8000, fundedCents: 8000, actor: "no_show", status: "arrived", hasHelper: true,
      arrivedAt, noShowNotifiedAt: arrivedAt, now: new Date(arrivedAt.getTime() + NO_SHOW_WAIT_MS),
    })).toMatchObject({ eligible: true, helperPayoutCents: 1500, requesterRefundCents: 6500 });
  });

  it("gives no unfunded guarantee on unpaid emergency Pay Now or Goodwill", () => {
    expect(calculateCancellationSettlement({ ...base, urgency: "emergency", fundedCents: 0, actor: "requester", status: "arrived", hasHelper: true, arrivedAt: new Date() }))
      .toMatchObject({ helperPayoutCents: 0, requesterRefundCents: 0 });
    expect(calculateCancellationSettlement({ ...base, paymentType: "goodwill", actor: "requester", status: "arrived", hasHelper: true, arrivedAt: new Date() }))
      .toMatchObject({ helperPayoutCents: 0, requesterRefundCents: 0 });
  });
});

describe("settleRequestCancellation (idempotency, partial refunds, 0% helper fee, PIF)", () => {
  const req = {
    id: 55, title: "Move sofa", status: "arrived", urgency: "medium",
    payment_type: "immediate", pay_it_forward_amount: 40, requester_id: 10, helper_id: 20,
    arrived_at: new Date("2026-12-26T12:00:00Z"),
    lat: 32.75, lng: -97.33, arrival_lat: 32.7501, arrival_lng: -97.3301,
  };
  const stripe = { refunds: { create: refundsCreate } } as unknown as Parameters<typeof settleRequestCancellation>[0]["stripeClient"];

  it("issues partial refund ($30) + full 25% helper payout ($10, 0% fee) once and ignores duplicate cancels", async () => {
    const first = await settleRequestCancellation({ request: req, actor: "requester", stripeClient: stripe });
    const second = await settleRequestCancellation({ request: req, actor: "requester", stripeClient: stripe });
    expect(first.duplicate).toBe(false);
    expect(second.duplicate).toBe(true);
    expect(refundsCreate).toHaveBeenCalledTimes(1);
    expect(refundsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ payment_intent: "pi_40", amount: 3000 }),
      expect.objectContaining({ idempotencyKey: "request-refund:55:pi_40:3000" }),
    );
    expect(executeHelperPayout).toHaveBeenCalledTimes(1);
    expect(executeHelperPayout).toHaveBeenCalledWith(
      expect.objectContaining({ amount_cents: 1000, platform_fee_cents: 0 }),
      1,
      stripe,
    );
    expect(settlementUpdates[0]).toMatchObject({ status: "settled", stripe_refund_id: "re_test_1", stripe_transfer_id: "tr_test_1" });
  });

  it("pays the helper from the Community Pool for a Pay It Forward post-arrival cancel", async () => {
    const res = await settleRequestCancellation({ request: { ...req, payment_type: "pay_it_forward" }, actor: "requester" });
    expect(res.policy.helperPayoutCents).toBe(1000);
    expect(payHelperFromPool).toHaveBeenCalledWith(expect.objectContaining({ requestId: 55, helperId: 20, amount: 10 }));
    expect(refundsCreate).not.toHaveBeenCalled();
  });

  it("refunds in full and pays no fee while the terms are unpublished", async () => {
    delete process.env["CANCELLATION_FEES_ENABLED"];
    const res = await settleRequestCancellation({ request: req, actor: "requester", stripeClient: stripe });
    expect(res.status).toBe("fees_disabled");
    expect(refundsCreate).toHaveBeenCalledWith(
      { payment_intent: "pi_40", metadata: { request_id: "55", refund_reason: "requester_cancelled" } },
      { idempotencyKey: "request-refund:55:pi_40" },
    );
    expect(executeHelperPayout).not.toHaveBeenCalled();
  });

  it("holds unverified arrival and started work for review without moving money", async () => {
    const far = await settleRequestCancellation({ request: { ...req, arrival_lat: 33.5 }, actor: "requester", stripeClient: stripe });
    const worked = await settleRequestCancellation({ request: { ...req, id: 56, work_started_at: new Date() }, actor: "requester", stripeClient: stripe });
    expect([far.status, worked.status]).toEqual(["needs_review", "needs_review"]);
    expect(refundsCreate).not.toHaveBeenCalled();
    expect(executeHelperPayout).not.toHaveBeenCalled();
  });

  it("resolves a held settlement exactly once with a partial refund", async () => {
    storedRow = { ...req, id: 101, request_id: 55, status: "needs_review", stage: "after_work_started", settlement_key: "k", gross_cents: 4000 };
    const first = await resolveHeldSettlement({ settlementId: 101, completedShare: 0.5, stripeClient: stripe });
    const second = await resolveHeldSettlement({ settlementId: 101, completedShare: 0.5, stripeClient: stripe });
    expect(first).toEqual({ ok: true, status: "settled" });
    expect(second.ok).toBe(false);
    expect(refundsCreate).toHaveBeenCalledTimes(1);
    expect(refundsCreate).toHaveBeenCalledWith(expect.objectContaining({ amount: 2000 }), expect.anything());
    expect(executeHelperPayout).toHaveBeenCalledWith(expect.objectContaining({ amount_cents: 2000, platform_fee_cents: 0 }), 1, stripe);
  });

  it("reports an unpaid helper as payout_pending instead of settled", async () => {
    stripeAccts = [];
    const res = await settleRequestCancellation({ request: req, actor: "requester", stripeClient: stripe });
    expect(res.status).toBe("payout_pending");
  });
});
