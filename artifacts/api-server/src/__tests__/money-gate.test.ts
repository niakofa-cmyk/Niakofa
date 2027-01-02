import { afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { readFileSync } from "node:fs";
import express from "express";
import request from "supertest";

// §11 item 2.65 — the server money gate. The paid model was reachable
// end-to-end with no kill switch (audit lane, live 8bec273): anonymous
// donations open, POST /stripe/payout without a release gate, cashout /
// Connect reachable, money workers unconditional. One server-enforced
// gate now covers every money-movement route and the money workers,
// OFF for the pilot until the owner sets FEATURE_MONEY_MOVEMENT=true.

const handler = jest.fn();
let app: express.Express;

beforeAll(async () => {
  const { moneyGate } = await import("../middlewares/money-gate");
  app = express();
  app.use(express.json());
  app.use(moneyGate);
  app.use((_req, res) => {
    handler();
    res.json({ ok: true });
  });
});

afterEach(() => {
  handler.mockClear();
  delete process.env.FEATURE_MONEY_MOVEMENT;
});

const MONEY_WRITES = [
  ["post", "/pool/contribute"],
  ["post", "/pool/donate"],
  ["post", "/stripe/payment-intent"],
  ["post", "/stripe/cancellation-authorization-intent"],
  ["post", "/stripe/cancellation-authorization-confirm"],
  ["post", "/stripe/connect/onboard"],
  ["post", "/stripe/payout"],
  ["post", "/civic/funding/budgets/12/payment-intent"],
  ["post", "/civic/funding/receipts/12/cancel"],
  ["post", "/griot/hubs/12/pledges"],
  ["post", "/requests/42/tip"],
  ["post", "/requests/42/pledge-repay"],
  ["post", "/requests/42/repayment-plan"],
] as const;

describe("money gate — movement off by default (pilot)", () => {
  it.each(MONEY_WRITES)("blocks %s %s with MONEY_MOVEMENT_OFF", async (method, path) => {
    const res = await request(app)[method](path).send({});
    expect(res.status).toBe(403);
    expect(res.body.error_code).toBe("MONEY_MOVEMENT_OFF");
    expect(handler).not.toHaveBeenCalled();
  });

  it("blocks the anonymous donation route without any auth context", async () => {
    const res = await request(app).post("/pool/donate").send({ amount: 500 });
    expect(res.status).toBe(403);
    expect(res.body.error_code).toBe("MONEY_MOVEMENT_OFF");
  });

  it("never gates the Stripe webhook (authorized money must be recorded)", async () => {
    const res = await request(app).post("/stripe/webhook").send({});
    expect(res.status).toBe(200);
    expect(handler).toHaveBeenCalled();
  });

  it("leaves reads open (balances, history, statuses stay visible)", async () => {
    for (const path of ["/pool/donate", "/wallet/cashout/history", "/stripe/payout", "/stripe/payment-transactions/7"]) {
      const res = await request(app).get(path);
      expect(res.status).toBe(200);
    }
    expect(handler).toHaveBeenCalledTimes(4);
  });

  it("leaves non-money writes open (Goodwill help is the pilot core)", async () => {
    for (const path of ["/requests", "/requests/42/claim", "/messages", "/pool/leaderboard"]) {
      const res = await request(app).post(path).send({});
      expect(res.status).toBe(200);
    }
  });

  it("opens every money route when the owner turns movement on", async () => {
    process.env.FEATURE_MONEY_MOVEMENT = "true";
    for (const [method, path] of MONEY_WRITES) {
      const res = await request(app)[method](path).send({});
      expect(res.status).toBe(200);
    }
    expect(handler).toHaveBeenCalledTimes(MONEY_WRITES.length);
  });
});

describe("money gate — wiring pins", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

  it("is mounted in the API router next to the launch gate", () => {
    const index = read("../routes/index.ts");
    expect(index).toContain('import { moneyGate } from "../middlewares/money-gate"');
    expect(index).toContain("router.use(moneyGate);");
  });

  it("is an owner-controlled launch flag, off unless explicitly true", () => {
    const flags = read("../lib/launch-flags.ts");
    expect(flags).toContain('"MONEY_MOVEMENT"');
    expect(flags).toContain("isMoneyMovementEnabled");
  });

  it("is checked by the money workers before they move money", () => {
    for (const rel of ["../workers/payout-worker.ts", "../workers/cashout-worker.ts", "../workers/pool-minimums-worker.ts"]) {
      expect(read(rel)).toContain("isMoneyMovementEnabled()");
    }
  });
});
