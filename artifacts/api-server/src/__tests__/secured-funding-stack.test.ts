import { describe, it, expect } from "@jest/globals";
import { readFileSync } from "node:fs";

// Payment redesign item 1 (adopted 2026-12-30): the automatic
// guaranteed-minimum pool top-up is retired in favor of secured-funding
// stacking — completion pays only funds that are actually secured
// (confirmed Pay Now payment, approved government funding, sponsor
// funds, or the Pay It Forward pool front, which is repaid).
// These source contracts keep the retired path from creeping back into
// the completion flow while the PIF front (pool second in the PIF
// waterfall, per the owner's 2026-12-30 correction) stays intact.
const requestsSrc = readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");
const createValidationSrc = readFileSync(new URL("../lib/request-create-validation.ts", import.meta.url), "utf8");

describe("secured-funding stack — automatic pool top-up retired at completion", () => {
  it("completion never computes or pays a guaranteed-minimum top-up", () => {
    expect(requestsSrc).not.toContain("computeGuaranteedMinimumTopUp");
    expect(requestsSrc).not.toContain('entryType: "guaranteed_minimum"');
  });

  it("completion never queues new pending minimums", () => {
    expect(requestsSrc).not.toContain("computeQueuedPendingMinimumOwed");
    expect(requestsSrc).not.toContain("queuePendingMinimum(");
  });

  it("the Pay It Forward pool front at completion remains (PIF waterfall: sponsors first, pool second)", () => {
    expect(requestsSrc).toContain('entryType: "helper_front"');
    expect(requestsSrc).toContain("payHelpersFromPool");
  });

  it("the compensation floor is still locked on the request at posting", () => {
    expect(requestsSrc).toContain("compensation_floor_amount: lockedCompensationFloor");
  });

  it("posting requires a Pay Now amount — unfunded help posts as Goodwill or PIF, never as paid", () => {
    expect(createValidationSrc).toContain("Pay Now needs an amount");
    expect(createValidationSrc).toContain('fields.payment_type === "immediate" && fields.pay_it_forward_amount == null');
  });

  it("request reads advertise approved sponsor funding as secured funds", () => {
    expect(requestsSrc).toContain("getApprovedSponsorFundingByRequestIds");
    expect(requestsSrc).toContain("sponsor_funded_amount");
  });

  it("request creation attaches no pool-subsidy expectation to the response", () => {
    expect(requestsSrc).not.toContain("livable_wage_info");
    expect(requestsSrc).not.toContain("subsidy_expected");
    expect(requestsSrc).not.toContain("pool guarantees the floor");
  });
});
