import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { readFileSync } from "node:fs";
import type * as PayoutService from "../lib/payout-service";

// §11 item 2.65 second ring — service-layer money-gate enforcement.
// The route middleware is the first ring, but executeHelperPayout (the
// single service that creates Stripe transfers) is also reachable from
// callers no route gate covers: the requester-confirm / auto-release
// release helpers in routes/requests.ts, releaseHeldPayout, and
// cancellation settlement. The service itself must refuse while money
// movement is off — before any Stripe call — with one exemption: an
// already-completed operation reconciles (records) a transfer that
// already moved, mirroring the webhook rule.

const stripeTransferCreate = jest.fn();
const stripeTransferList = jest.fn();
const stripeTransferRetrieve = jest.fn();
const broadcast = jest.fn();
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

function claimInsertChain() {
  return {
    values: jest.fn(() => ({
      onConflictDoNothing: jest.fn(() => ({
        returning: jest.fn(async () => claimInsertResult),
      })),
    })),
  };
}

function ledgerInsertChain() {
  return {
    values: jest.fn(() => ({
      onConflictDoNothing: jest.fn(async () => undefined),
    })),
  };
}

const tx = {
  insert: jest.fn((table: unknown) =>
    table === payoutOperationsTable ? claimInsertChain() : ledgerInsertChain()),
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
  transaction: jest.fn(async (callback: (transaction: typeof tx) => Promise<unknown>) => callback(tx)),
  insert: jest.fn(),
  update: jest.fn(() => ({
    set: jest.fn(() => ({ where: jest.fn(async () => undefined) })),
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

jest.unstable_mockModule("../lib/ws-hub", () => ({ broadcast }));
jest.unstable_mockModule("../lib/stripe-config", () => ({
  getStripeSecretKey: () => "sk_test_offline",
}));
jest.unstable_mockModule("../lib/government-funding-reconciliation", () => ({
  recordGovernmentFundingTransfer: jest.fn(),
}));

let executeHelperPayout: typeof PayoutService.executeHelperPayout;

beforeAll(async () => {
  ({ executeHelperPayout } = await import("../lib/payout-service"));
});

const jobData = {
  request_id: 10,
  helper_id: 20,
  requester_id: 30,
  amount_cents: 10000,
  platform_fee_cents: 0,
  stripe_account_id: "acct_test",
  request_title: "Ring test",
};

const freshOperation = {
  id: 1,
  state: "authorized",
  request_id: 10,
  helper_id: 20,
  requester_id: 30,
  amount_cents: 10000,
  platform_fee_cents: 0,
  stripe_account_id: "acct_test",
  stripe_transfer_id: null,
};

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.FEATURE_MONEY_MOVEMENT;
  claimInsertResult = [freshOperation];
  existingOperation = [];
  completedUpdateResult = [{ id: 1 }];
  stripeTransferCreate.mockResolvedValue({ id: "tr_new" });
  stripeTransferList.mockResolvedValue({ data: [] });
  stripeTransferRetrieve.mockResolvedValue({ id: "tr_existing" });
});

afterEach(() => {
  delete process.env.FEATURE_MONEY_MOVEMENT;
});

describe("executeHelperPayout — service-layer money gate (§11 item 2.65 second ring)", () => {
  it("refuses with MONEY_MOVEMENT_OFF before any Stripe call while the gate is off", async () => {
    await expect(executeHelperPayout(jobData, 1)).rejects.toMatchObject({
      code: "MONEY_MOVEMENT_OFF",
    });
    expect(stripeTransferCreate).not.toHaveBeenCalled();
    expect(stripeTransferList).not.toHaveBeenCalled();
    expect(stripeTransferRetrieve).not.toHaveBeenCalled();
    // The funding read happens after the gate in the transfer path; a
    // refusal must not reach it either.
    expect(db.select).not.toHaveBeenCalled();
  });

  it("still reconciles an already-completed operation while the gate is off", async () => {
    claimInsertResult = [];
    existingOperation = [{ ...freshOperation, state: "completed", stripe_transfer_id: "tr_existing" }];
    const transfer = await executeHelperPayout(jobData, 1);
    expect(transfer.id).toBe("tr_existing");
    expect(stripeTransferRetrieve).toHaveBeenCalledWith("tr_existing");
    expect(stripeTransferCreate).not.toHaveBeenCalled();
  });

  it("creates the transfer when the owner has turned money movement on", async () => {
    process.env.FEATURE_MONEY_MOVEMENT = "true";
    const transfer = await executeHelperPayout(jobData, 1);
    expect(transfer.id).toBe("tr_new");
    expect(stripeTransferCreate).toHaveBeenCalledTimes(1);
  });
});

describe("second-ring pins — scheduler scan and prod attestation", () => {
  const scheduler = readFileSync(new URL("../lib/scheduler.ts", import.meta.url), "utf8");
  const health = readFileSync(new URL("../routes/health.ts", import.meta.url), "utf8");
  const launchFlags = readFileSync(new URL("../lib/launch-flags.ts", import.meta.url), "utf8");

  it("the hourly auto-release scan checks the gate before scanning", () => {
    const fnStart = scheduler.indexOf("export async function processPayoutAutoReleases");
    expect(fnStart).toBeGreaterThanOrEqual(0);
    const gateCheck = scheduler.indexOf("if (!isMoneyMovementEnabled()) return 0;", fnStart);
    const firstQuery = scheduler.indexOf("await db", fnStart);
    expect(gateCheck).toBeGreaterThan(fnStart);
    expect(gateCheck).toBeLessThan(firstQuery);
  });

  it("healthz attests the money gate's live state (boolean only)", () => {
    expect(health).toContain('money_movement: isMoneyMovementEnabled() ? "on" : "off"');
  });

  it("launch-flags owns the shared gate error and the service assertion", () => {
    expect(launchFlags).toContain("export function assertMoneyMovementEnabled()");
    expect(launchFlags).toContain('code: "MONEY_MOVEMENT_OFF"');
  });
});
