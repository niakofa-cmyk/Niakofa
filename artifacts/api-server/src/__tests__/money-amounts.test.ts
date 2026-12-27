import { HubPledgeBody, RecurringPayAmount, TipWalletBody, isExactCentAmount, isNonNegativeExactCentAmount } from "../lib/money-amounts";

describe("TipWalletBody", () => {
  it("accepts whole cents in range", () => {
    expect(TipWalletBody.safeParse({ tip_amount_cents: 50 }).success).toBe(true);
    expect(TipWalletBody.safeParse({ tip_amount_cents: 10_000 }).success).toBe(true);
  });

  it("rejects fractional cents, strings, and out-of-range values", () => {
    expect(TipWalletBody.safeParse({ tip_amount_cents: 50.5 }).success).toBe(false);
    expect(TipWalletBody.safeParse({ tip_amount_cents: "500" }).success).toBe(false);
    expect(TipWalletBody.safeParse({ tip_amount_cents: 49 }).success).toBe(false);
    expect(TipWalletBody.safeParse({ tip_amount_cents: 10_001 }).success).toBe(false);
    expect(TipWalletBody.safeParse({}).success).toBe(false);
  });
});

describe("isExactCentAmount", () => {
  it("accepts whole-cent dollar amounts despite float error", () => {
    expect(isExactCentAmount(1)).toBe(true);
    expect(isExactCentAmount(19.99)).toBe(true);
    expect(isExactCentAmount(0.1 + 0.2)).toBe(true);
  });

  it("rejects sub-cent, non-finite, and non-number amounts", () => {
    expect(isExactCentAmount(1.005)).toBe(false);
    expect(isExactCentAmount(10.999)).toBe(false);
    expect(isExactCentAmount(Number.NaN)).toBe(false);
    expect(isExactCentAmount(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isExactCentAmount("5.00")).toBe(false);
    expect(isExactCentAmount(undefined)).toBe(false);
  });
});

describe("isNonNegativeExactCentAmount", () => {
  it("accepts zero and exact cents up to the cap", () => {
    expect(isNonNegativeExactCentAmount(0, 100_000)).toBe(true);
    expect(isNonNegativeExactCentAmount(19.99, 100_000)).toBe(true);
    expect(isNonNegativeExactCentAmount(100_000, 100_000)).toBe(true);
  });

  it("rejects negative, sub-cent, non-finite, and over-cap amounts", () => {
    expect(isNonNegativeExactCentAmount(-0.01, 100_000)).toBe(false);
    expect(isNonNegativeExactCentAmount(1.005, 100_000)).toBe(false);
    expect(isNonNegativeExactCentAmount(Number.NaN, 100_000)).toBe(false);
    expect(isNonNegativeExactCentAmount(Number.POSITIVE_INFINITY, 100_000)).toBe(false);
    expect(isNonNegativeExactCentAmount(100_000.01, 100_000)).toBe(false);
    expect(isNonNegativeExactCentAmount("19.99", 100_000)).toBe(false);
  });
});

describe("HubPledgeBody", () => {
  it("accepts a whole hub id and exact-cent amount in range", () => {
    expect(HubPledgeBody.safeParse({ from_hub_id: 3, amount: 0.5 }).success).toBe(true);
    expect(HubPledgeBody.safeParse({ from_hub_id: 3, amount: 19.99, message: "help" }).success).toBe(true);
    expect(HubPledgeBody.safeParse({ from_hub_id: 3, amount: 5000 }).success).toBe(true);
  });

  it("rejects sub-cent/below-minimum amounts and fractional hub ids", () => {
    expect(HubPledgeBody.safeParse({ from_hub_id: 3, amount: 10.005 }).success).toBe(false);
    expect(HubPledgeBody.safeParse({ from_hub_id: 3, amount: 0.01 }).success).toBe(false);
    expect(HubPledgeBody.safeParse({ from_hub_id: 3, amount: 5000.01 }).success).toBe(false);
    expect(HubPledgeBody.safeParse({ from_hub_id: 1.5, amount: 10 }).success).toBe(false);
    expect(HubPledgeBody.safeParse({ from_hub_id: 0, amount: 10 }).success).toBe(false);
    expect(HubPledgeBody.safeParse({ from_hub_id: "3", amount: 10 }).success).toBe(false);
  });
});

describe("RecurringPayAmount", () => {
  it("accepts exact-cent amounts in range", () => {
    expect(RecurringPayAmount.safeParse(1).success).toBe(true);
    expect(RecurringPayAmount.safeParse(19.99).success).toBe(true);
    expect(RecurringPayAmount.safeParse(500).success).toBe(true);
  });

  it("rejects sub-cent, non-finite, and out-of-range amounts", () => {
    expect(RecurringPayAmount.safeParse(10.005).success).toBe(false);
    expect(RecurringPayAmount.safeParse(Number.NaN).success).toBe(false);
    expect(RecurringPayAmount.safeParse(Number.POSITIVE_INFINITY).success).toBe(false);
    expect(RecurringPayAmount.safeParse(0.99).success).toBe(false);
    expect(RecurringPayAmount.safeParse(500.01).success).toBe(false);
    expect(RecurringPayAmount.safeParse("25").success).toBe(false);
  });
});
