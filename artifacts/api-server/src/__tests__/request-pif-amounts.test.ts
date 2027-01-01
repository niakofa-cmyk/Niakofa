import { describe, expect, it } from "@jest/globals";
import { resolvePifAmounts } from "../lib/request-pif-amounts.js";

/**
 * PIF split-brain contract: for pay_it_forward, the pool-front amount
 * (pay_it_forward_amount) and the repayment pledge (pledge_amount) are one
 * fact and must be stored identically, whichever field the caller supplied.
 * The request form supplies only pledge_amount; the reserve gate, in-flight
 * commitment sums, and completion front all read pay_it_forward_amount.
 */
describe("resolvePifAmounts", () => {
  it("mirrors a pledge-only PIF amount into the pool-front amount (the form's shape)", () => {
    expect(resolvePifAmounts("pay_it_forward", null, 50)).toEqual({
      pay_it_forward_amount: 50,
      pledge_amount: 50,
    });
    expect(resolvePifAmounts("pay_it_forward", undefined, 25.5)).toEqual({
      pay_it_forward_amount: 25.5,
      pledge_amount: 25.5,
    });
  });

  it("mirrors an amount-only PIF value into the repayment pledge (recurring/API shape)", () => {
    expect(resolvePifAmounts("pay_it_forward", 40, null)).toEqual({
      pay_it_forward_amount: 40,
      pledge_amount: 40,
    });
  });

  it("resolves conflicting PIF amounts to the pool-front amount for both columns", () => {
    expect(resolvePifAmounts("pay_it_forward", 60, 45)).toEqual({
      pay_it_forward_amount: 60,
      pledge_amount: 60,
    });
  });

  it("keeps an amount-free PIF request amount-free", () => {
    expect(resolvePifAmounts("pay_it_forward", null, null)).toEqual({
      pay_it_forward_amount: null,
      pledge_amount: null,
    });
    expect(resolvePifAmounts("pay_it_forward", undefined, undefined)).toEqual({
      pay_it_forward_amount: null,
      pledge_amount: null,
    });
  });

  it("leaves other payment types untouched", () => {
    expect(resolvePifAmounts("immediate", 75, null)).toEqual({
      pay_it_forward_amount: 75,
      pledge_amount: null,
    });
    expect(resolvePifAmounts("goodwill", null, null)).toEqual({
      pay_it_forward_amount: null,
      pledge_amount: null,
    });
    expect(resolvePifAmounts(undefined, null, 30)).toEqual({
      pay_it_forward_amount: null,
      pledge_amount: 30,
    });
  });

  it("is wired into both request-creation paths", async () => {
    const { readFile } = await import("node:fs/promises");
    const requests = await readFile(new URL("../routes/requests.ts", import.meta.url), "utf8");
    const recurring = await readFile(new URL("../routes/recurring.ts", import.meta.url), "utf8");
    expect(requests).toContain("resolvePifAmounts(");
    expect(requests).toContain("pay_it_forward_amount: pifAmounts.pay_it_forward_amount");
    // (The "pledge:" reserve-check pin retired with the funded-reserve gate in §11 item 3 slice 5.)
    expect(requests).toContain("pledge_amount: pifAmounts.pledge_amount");
    expect(recurring).toContain("resolvePifAmounts(");
    expect(recurring).toContain("pledge_amount: resolvePifAmounts(");
  });
});
