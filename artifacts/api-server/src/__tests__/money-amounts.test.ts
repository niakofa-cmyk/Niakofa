import { HubPledgeBody, RecurringPayAmount, TipWalletBody, isExactCentAmount, isNonNegativeExactCentAmount, isValidCommunityHourlyRate, isValidCommunityTargetReserve, isValidPledgePaymentAmount, isValidPoolGuaranteedMinimum, isValidPoolMinimumHourlyRate, resolvePledgeSubsidy, isCivicFinalCostWithinEstimate } from "../lib/money-amounts";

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

describe("community pool settings", () => {
  it("accepts exact-cent hourly rates and target reserves in range", () => {
    expect(isValidCommunityHourlyRate(15)).toBe(true);
    expect(isValidCommunityHourlyRate(22.5)).toBe(true);
    expect(isValidCommunityHourlyRate(999)).toBe(true);
    expect(isValidCommunityTargetReserve(10_000)).toBe(true);
    expect(isValidCommunityTargetReserve(10_000_000)).toBe(true);
  });

  it("rejects sub-cent, non-finite, and unbounded values", () => {
    expect(isValidCommunityHourlyRate(15.005)).toBe(false);
    expect(isValidCommunityHourlyRate(0)).toBe(false);
    expect(isValidCommunityHourlyRate(999.01)).toBe(false);
    expect(isValidCommunityHourlyRate(1e308)).toBe(false);
    expect(isValidCommunityHourlyRate(Number.NaN)).toBe(false);
    expect(isValidCommunityHourlyRate("15")).toBe(false);
    expect(isValidCommunityTargetReserve(10_000.005)).toBe(false);
    expect(isValidCommunityTargetReserve(0)).toBe(false);
    expect(isValidCommunityTargetReserve(10_000_000.01)).toBe(false);
    expect(isValidCommunityTargetReserve(1e308)).toBe(false);
    expect(isValidCommunityTargetReserve(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isValidCommunityTargetReserve("10000")).toBe(false);
  });
});

describe("global pool settings", () => {
  it("accepts exact-cent wage floors in range, including a zero flat minimum", () => {
    expect(isValidPoolMinimumHourlyRate(15)).toBe(true);
    expect(isValidPoolMinimumHourlyRate(22.5)).toBe(true);
    expect(isValidPoolMinimumHourlyRate(999)).toBe(true);
    expect(isValidPoolGuaranteedMinimum(0)).toBe(true);
    expect(isValidPoolGuaranteedMinimum(20.25)).toBe(true);
    expect(isValidPoolGuaranteedMinimum(9999)).toBe(true);
  });

  it("rejects sub-cent, non-finite, and out-of-range wage floors", () => {
    expect(isValidPoolMinimumHourlyRate(15.005)).toBe(false);
    expect(isValidPoolMinimumHourlyRate(0)).toBe(false);
    expect(isValidPoolMinimumHourlyRate(999.01)).toBe(false);
    expect(isValidPoolMinimumHourlyRate(Number.NaN)).toBe(false);
    expect(isValidPoolGuaranteedMinimum(20.005)).toBe(false);
    expect(isValidPoolGuaranteedMinimum(-0.01)).toBe(false);
    expect(isValidPoolGuaranteedMinimum(9999.01)).toBe(false);
    expect(isValidPoolGuaranteedMinimum(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isValidPoolGuaranteedMinimum("20")).toBe(false);
  });
});

describe("isValidPledgePaymentAmount", () => {
  it("accepts exact-cent amounts up to the outstanding balance", () => {
    expect(isValidPledgePaymentAmount(0.01, 50, 0)).toBe(true);
    expect(isValidPledgePaymentAmount(19.99, 50, 30.01)).toBe(true);
    expect(isValidPledgePaymentAmount(50, 50, null)).toBe(true);
  });

  it("rejects sub-cent, over-outstanding, and no-pledge amounts", () => {
    expect(isValidPledgePaymentAmount(10.005, 50, 0)).toBe(false);
    expect(isValidPledgePaymentAmount(20, 50, 30.01)).toBe(false);
    expect(isValidPledgePaymentAmount(50.01, 50, 0)).toBe(false);
    expect(isValidPledgePaymentAmount(10, 50, 50)).toBe(false);
    expect(isValidPledgePaymentAmount(10, null, 0)).toBe(false);
    expect(isValidPledgePaymentAmount(10, 0, 0)).toBe(false);
    expect(isValidPledgePaymentAmount(0, 50, 0)).toBe(false);
    expect(isValidPledgePaymentAmount(Number.NaN, 50, 0)).toBe(false);
  });
});

describe("resolvePledgeSubsidy", () => {
  it("defaults to the full outstanding balance and fully covers", () => {
    expect(resolvePledgeSubsidy(undefined, 50, 30.01)).toEqual({
      amount: 19.99, outstanding: 19.99, fullyCovers: true,
    });
    expect(resolvePledgeSubsidy(null, 50, null)).toEqual({
      amount: 50, outstanding: 50, fullyCovers: true,
    });
  });

  it("treats a partial amount as a pay-down, not forgiveness", () => {
    expect(resolvePledgeSubsidy(1, 50, 0)).toEqual({
      amount: 1, outstanding: 50, fullyCovers: false,
    });
  });

  it("rejects over-outstanding, sub-cent, and non-positive amounts", () => {
    expect(resolvePledgeSubsidy(500, 50, 0)).toBeNull();
    expect(resolvePledgeSubsidy(19.995, 50, 30.01)).toBeNull();
    expect(resolvePledgeSubsidy(0, 50, 0)).toBeNull();
    expect(resolvePledgeSubsidy(-5, 50, 0)).toBeNull();
    expect(resolvePledgeSubsidy("10", 50, 0)).toBeNull();
  });

  it("rejects pledges with nothing outstanding", () => {
    expect(resolvePledgeSubsidy(undefined, 50, 50)).toBeNull();
    expect(resolvePledgeSubsidy(10, 50, 60)).toBeNull();
    expect(resolvePledgeSubsidy(undefined, null, 0)).toBeNull();
    expect(resolvePledgeSubsidy(undefined, 0, 0)).toBeNull();
  });
});

describe("isCivicFinalCostWithinEstimate", () => {
  it("allows final cost at or below the sponsor estimate", () => {
    expect(isCivicFinalCostWithinEstimate(50, "50.00")).toBe(true);
    expect(isCivicFinalCostWithinEstimate(19.99, 50)).toBe(true);
    expect(isCivicFinalCostWithinEstimate(0, 0)).toBe(true);
  });

  it("rejects invoicing above the authorized estimate", () => {
    expect(isCivicFinalCostWithinEstimate(50.01, "50.00")).toBe(false);
    expect(isCivicFinalCostWithinEstimate(100_000, 25)).toBe(false);
    expect(isCivicFinalCostWithinEstimate(1, 0)).toBe(false);
  });

  it("imposes no bound when the sponsor set no estimate", () => {
    expect(isCivicFinalCostWithinEstimate(500, null)).toBe(true);
    expect(isCivicFinalCostWithinEstimate(500, undefined)).toBe(true);
  });

  it("rejects sub-cent finals and malformed estimates", () => {
    expect(isCivicFinalCostWithinEstimate(10.005, 50)).toBe(false);
    expect(isCivicFinalCostWithinEstimate(10, "not-a-number")).toBe(false);
    expect(isCivicFinalCostWithinEstimate(-1, 50)).toBe(false);
  });
});
