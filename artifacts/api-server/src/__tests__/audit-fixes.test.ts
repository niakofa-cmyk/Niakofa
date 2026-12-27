import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type * as ReserveLock from "../lib/pif-reserve-lock";
import type * as HeldPayout from "../lib/held-payout";

const events: string[] = [];
let operations: Array<Record<string, unknown>> = [];
const executeHelperPayout = jest.fn(async (_data: unknown, _attempt: number) => undefined);
const db = {
  transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: jest.fn(async () => undefined) })),
  select: jest.fn(() => ({ from: () => ({ where: async () => operations }) })),
};

jest.unstable_mockModule("@workspace/db", () => ({ db, payoutOperationsTable: { request_id: "request_id" } }));
jest.unstable_mockModule("drizzle-orm", () => ({ eq: jest.fn(), sql: jest.fn() }));
jest.unstable_mockModule("../lib/payout-service", () => ({ executeHelperPayout }));
jest.unstable_mockModule("../lib/logger", () => ({ logger: { error: jest.fn() } }));

let withPifReserveLock: typeof ReserveLock.withPifReserveLock;
let releaseHeldPayout: typeof HeldPayout.releaseHeldPayout;

beforeAll(async () => {
  ({ withPifReserveLock } = await import("../lib/pif-reserve-lock"));
  ({ releaseHeldPayout } = await import("../lib/held-payout"));
});
beforeEach(() => {
  events.length = 0;
  executeHelperPayout.mockClear();
});

describe("withPifReserveLock", () => {
  it("finishes one check-and-insert before starting the next, even after a failure", async () => {
    const step = (name: string, fail = false) => withPifReserveLock(async () => {
      events.push(`${name}:start`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push(`${name}:end`);
      if (fail) throw new Error(name);
    });
    await Promise.allSettled([step("a", true), step("b")]);
    expect(events).toEqual(["a:start", "a:end", "b:start", "b:end"]);
  });
});

describe("releaseHeldPayout", () => {
  it("runs unfinished operations and skips completed ones", async () => {
    const base = { request_id: 7, helper_id: 2, requester_id: 3, amount_cents: 1000, platform_fee_cents: 50, stripe_account_id: "acct" };
    operations = [{ ...base, state: "failed" }, { ...base, helper_id: 4, state: "completed" }];
    await releaseHeldPayout(7);
    expect(executeHelperPayout).toHaveBeenCalledTimes(1);
    expect(executeHelperPayout).toHaveBeenCalledWith({ ...base, request_title: "" }, 1);
  });
});
