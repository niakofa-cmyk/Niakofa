import { TipWalletBody, isExactCentAmount } from "../lib/money-amounts";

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
