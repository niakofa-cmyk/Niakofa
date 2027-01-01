import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";

const stripeTransferCreate = jest.fn();
const stripeTransferList = jest.fn();
const stripeTransferRetrieve = jest.fn();
const broadcast = jest.fn();
const paymentValues: unknown[] = [];
const earningValues: unknown[] = [];
const operationFailureValues: unknown[] = [];
let claimInsertResult: unknown[] = [];
let existingOperation: unknown[] = [];
let completedUpdateResult: unknown[] = [];

const payoutOperationsTable = {
  id: "payout_operation_id",
  request_id: "request_id",
  helper_id: "helper_id",
  requester_id: "requester_id",
  amount_cents: "amount_cents",
  platform_fee_cents: "platform_fee_cents",
  stripe_account_id: "stripe_account_id",
  state: "state",
  stripe_transfer_id: "stripe_transfer_id",
  operation_key: "operation_key",
};
const transactionsTable = { id: "transaction_id" };

function paymentInsertChain() {
  return {
    values: jest.fn((values: unknown) => {
      paymentValues.push(values);
      return {
        onConflictDoNothing: jest.fn(() => ({
          returning: jest.fn(async () => claimInsertResult),
        })),
      };
    }),
  };
}

function earningInsertChain() {
  return {
    values: jest.fn((values: unknown) => {
      earningValues.push(values);
      return {
        onConflictDoNothing: jest.fn(async () => undefined),
      };
    }),
  };
}

const tx = {
  insert: jest.fn((table: unknown) =>
    table === payoutOperationsTable ? paymentInsertChain() : earningInsertChain()),
  select: jest.fn(() => ({
    from: jest.fn(() => ({
      where: jest.fn(() => ({
        limit: jest.fn(async () => existingOperation),
      })),
    })),
  })),
  update: jest.fn(() => ({
    set: jest.fn(() => ({
      where: jest.fn(() => ({
        returning: jest.fn(async () => completedUpdateResult),
      })),
    })),
  })),
};

const db = {
  select: jest.fn(() => ({
    from: jest.fn(() => ({
      where: jest.fn(async () => [{ amount: 10000 }]),
    })),
  })),
  transaction: jest.fn(async (callback: (transaction: typeof tx) => Promise<void>) => callback(tx)),
  insert: jest.fn(),
  update: jest.fn(() => ({
    set: jest.fn((values: unknown) => {
      operationFailureValues.push(values);
      return { where: jest.fn(async () => undefined) };
    }),
  })),
};

jest.unstable_mockModule("@workspace/db", () => ({
  db,
  payoutOperationsTable,
  requestCancellationSettlementsTable: {},
  transactionsTable,
  governmentRequestFundingTable: { request_id: "request_id", status: "status", amount: "amount" },
  paymentTransactionsTable: { request_id: "request_id", state: "state", amount: "amount", requester_id: "requester_id", payment_type: "payment_type" },
}));

jest.unstable_mockModule("stripe", () => ({
  default: class StripeMock {
    transfers = {
      create: stripeTransferCreate,
      list: stripeTransferList,
      retrieve: stripeTransferRetrieve,
    };
  },
}));

jest.unstable_mockModule("bullmq", () => ({
  Worker: class WorkerMock {
    on = jest.fn();
  },
}));

jest.unstable_mockModule("../lib/queue", () => ({
  getRedisConnection: jest.fn(),
  QUEUE: { PAYOUTS: "payouts" },
}));

jest.unstable_mockModule("../lib/ws-hub", () => ({ broadcast }));
jest.unstable_mockModule("../lib/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.unstable_mockModule("../lib/stripe-config", () => ({
  getStripeSecretKey: () => "sk_test_offline",
}));
jest.unstable_mockModule("../lib/government-funding-reconciliation", () => ({
  recordGovernmentFundingTransfer: jest.fn(),
}));
jest.unstable_mockModule("../lib/worker-lifecycle", () => ({ trackWorker: jest.fn() }));
jest.unstable_mockModule("drizzle-orm", () => ({
  and: jest.fn((...conditions: unknown[]) => conditions),
  eq: jest.fn((left: unknown, right: unknown) => [left, right]),
  isNotNull: jest.fn((value: unknown) => value),
  isNull: jest.fn((value: unknown) => value),
  sql: jest.fn(),
}));

let processPayout: (job: unknown) => Promise<void>;

beforeAll(async () => {
  ({ processPayout } = await import("../workers/payout-worker"));
});

beforeEach(() => {
  jest.clearAllMocks();
  // These tests exercise the worker with money movement ON (§11 item
  // 2.65 gate); the gate-off behavior is pinned separately below.
  process.env.FEATURE_MONEY_MOVEMENT = "true";
  paymentValues.length = 0;
  earningValues.length = 0;
  operationFailureValues.length = 0;
  claimInsertResult = [{
    id: 1,
    state: "authorized",
    request_id: 10,
    helper_id: 20,
    requester_id: 30,
    amount_cents: 10000,
    platform_fee_cents: 0,
    stripe_account_id: "acct_test",
    stripe_transfer_id: null,
  }];
  existingOperation = [];
  completedUpdateResult = [{ id: 1 }];
  stripeTransferCreate.mockResolvedValue({ id: "tr_restart_safe" });
  stripeTransferList.mockResolvedValue({ data: [] });
  stripeTransferRetrieve.mockResolvedValue({ id: "tr_restart_safe" });
});

const job = {
  data: {
    request_id: 10,
    helper_id: 20,
    requester_id: 30,
    amount_cents: 10000,
    platform_fee_cents: 0,
    stripe_account_id: "acct_test",
    request_title: "Restart-safe help",
  },
  attemptsMade: 1,
  discard: jest.fn(),
};

describe("payout worker restart idempotency", () => {
  it("discards the job without transferring while the §11 item 2.65 money gate is off", async () => {
    delete process.env.FEATURE_MONEY_MOVEMENT;
    const gateJob = { ...job, discard: jest.fn() };
    await processPayout(gateJob);
    expect(gateJob.discard).toHaveBeenCalled();
    expect(stripeTransferCreate).not.toHaveBeenCalled();
  });

  it("rejects any helper deduction instead of transferring a reduced amount", async () => {
    await expect(processPayout({
      ...job,
      data: { ...job.data, platform_fee_cents: 1 },
    })).rejects.toThrow("Nonzero helper payout deductions are disabled.");
    expect(stripeTransferCreate).not.toHaveBeenCalled();
  });

  it("records the Stripe transfer and helper history with a stable operation key", async () => {
    await processPayout(job);

    expect(paymentValues).toHaveLength(1);
    expect(stripeTransferCreate).toHaveBeenCalledTimes(1);
    expect(earningValues).toEqual([
      expect.objectContaining({
        idempotency_key: "payout-10-20",
        amount: 100,
      }),
    ]);
  });

  it("uses an identical Stripe payload when a payout job is retried", async () => {
    await processPayout(job);
    await processPayout({ ...job, attemptsMade: 2 });

    expect(stripeTransferCreate).toHaveBeenCalledTimes(2);
    const [firstParams, firstOptions] = stripeTransferCreate.mock.calls[0];
    const [retryParams, retryOptions] = stripeTransferCreate.mock.calls[1];
    expect(retryParams).toEqual(firstParams);
    expect(retryOptions).toEqual(firstOptions);
    expect(firstParams).toEqual(expect.not.objectContaining({
      metadata: expect.objectContaining({ attempt: expect.anything() }),
    }));
  });

  it("repairs missing helper history without duplicating the completed payment", async () => {
    claimInsertResult = [];
    existingOperation = [{
      id: 1,
      state: "completed",
      request_id: 10,
      helper_id: 20,
      requester_id: 30,
      amount_cents: 10000,
      platform_fee_cents: 0,
      stripe_account_id: "acct_test",
      stripe_transfer_id: "tr_restart_safe",
    }];

    await processPayout(job);

    expect(stripeTransferRetrieve).toHaveBeenCalledWith("tr_restart_safe");
    expect(stripeTransferCreate).not.toHaveBeenCalled();
    expect(earningValues).toEqual([
      expect.objectContaining({ idempotency_key: "payout-10-20" }),
    ]);
  });

  it("reconciles an earlier Stripe transfer after a crash without creating another", async () => {
    claimInsertResult = [];
    existingOperation = [{
      id: 1,
      state: "authorized",
      request_id: 10,
      helper_id: 20,
      requester_id: 30,
      amount_cents: 10000,
      platform_fee_cents: 0,
      stripe_account_id: "acct_test",
      stripe_transfer_id: null,
    }];
    stripeTransferList.mockResolvedValue({
      data: [{
        id: "tr_restart_safe",
        destination: "acct_test",
        amount: 10000,
        currency: "usd",
        metadata: {
          request_id: "10",
          helper_id: "20",
          operation_key: "payout-10-20",
          platform_fee_cents: "0",
        },
      }],
    });

    await processPayout(job);

    expect(stripeTransferCreate).not.toHaveBeenCalled();
    expect(earningValues).toHaveLength(1);
  });

  it("fails closed when the durable operation belongs to another helper", async () => {
    claimInsertResult = [];
    existingOperation = [{
      id: 1,
      state: "authorized",
      request_id: 10,
      helper_id: 99,
      requester_id: 30,
      amount_cents: 10000,
      platform_fee_cents: 0,
      stripe_account_id: "acct_test",
      stripe_transfer_id: null,
    }];

    await expect(processPayout(job)).rejects.toThrow("identity conflict");
    expect(earningValues).toHaveLength(0);
  });

  it("fails fast when Stripe Accounts v2 recipient transfer capability is missing", async () => {
    const capabilityError = Object.assign(
      new Error("Destination recipient capability is not active"),
      { code: "insufficient_capabilities_for_transfer" },
    );
    stripeTransferCreate.mockRejectedValueOnce(capabilityError);

    await expect(processPayout(job)).rejects.toBe(capabilityError);

    expect(job.discard).toHaveBeenCalledTimes(1);
    expect(operationFailureValues).toEqual([
      expect.objectContaining({
        state: "failed",
        notes: expect.stringContaining("stripe_balance.stripe_transfers"),
      }),
    ]);
    expect(earningValues).toHaveLength(0);
  });
});