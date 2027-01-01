/**
 * §11 item 2.6 remainder — Nia copy scrub.
 *
 * Nia's system prompt still taught the retired paid model: helpers "get
 * paid a livable wage," could "earn real money" and "build a livable
 * income," the Goodwill Fund "holds earnings," the Benevolence Wallet held
 * spendable pledges, and Pay It Forward was a pay-it-back-later debt with
 * the pool covering the helper. Under the adopted free mutual-aid model
 * helping is never paid, gratitude money goes into the Community Cost Fund
 * in the helper's honor (never to the helper), the fund repays documented
 * out-of-pocket costs only on approval, and the person helped owes nothing
 * back. These pins keep Nia from re-teaching the paid model.
 */
import { describe, it, expect } from "@jest/globals";
import { NIA_SYSTEM_PROMPT } from "../prompts/nia.js";

describe("Nia system prompt — free mutual-aid contract", () => {
  it("never promises pay, wages, earnings, or income for helping", () => {
    expect(NIA_SYSTEM_PROMPT).not.toContain("livable wage");
    expect(NIA_SYSTEM_PROMPT).not.toContain("livable income");
    expect(NIA_SYSTEM_PROMPT).not.toContain("earn real money");
    expect(NIA_SYSTEM_PROMPT).not.toContain("get paid");
    expect(NIA_SYSTEM_PROMPT).not.toContain("holds earnings");
    expect(NIA_SYSTEM_PROMPT).not.toContain("Wallet tab: earnings");
  });

  it("never frames Pay It Forward as a debt the helper collects", () => {
    expect(NIA_SYSTEM_PROMPT).not.toContain("pay it back");
    expect(NIA_SYSTEM_PROMPT).not.toContain("helper is paid over time");
    expect(NIA_SYSTEM_PROMPT).not.toContain("covers the helper immediately");
    expect(NIA_SYSTEM_PROMPT).not.toContain("spend when you need to");
  });

  it("teaches the free mutual-aid model instead", () => {
    expect(NIA_SYSTEM_PROMPT).toContain("free mutual aid");
    expect(NIA_SYSTEM_PROMPT).toContain("never paid");
    expect(NIA_SYSTEM_PROMPT).toContain("Community Cost Fund");
    expect(NIA_SYSTEM_PROMPT).toContain("in the helper's honor");
    expect(NIA_SYSTEM_PROMPT).toContain("documented out-of-pocket costs");
    expect(NIA_SYSTEM_PROMPT).toContain("You owe nothing back.");
  });
});
