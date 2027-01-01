import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";

// Free mutual-aid design §5 / build order §11.1 (adopted 2026-12-31):
// every helper affirms the Helper Covenant before applying. The covenant
// records, truthfully, that helping is unpaid volunteering — Niakofa is
// not the helper's employer, nobody owes payment, the helper may decline
// or stop at any time, and out-of-pocket costs are reimbursed against a
// receipt (repayment of expense, never payment for time). It must not be
// framed as waiving legal rights.
const onboarding = readFileSync(
  new URL("../../pages/helper-onboarding.tsx", import.meta.url),
  "utf8",
);

describe("helper covenant (§11.1)", () => {
  it("is the first onboarding step and gates both advancing and submitting", () => {
    expect(onboarding).toContain('{ id: "covenant",     label: "Covenant"');
    expect(onboarding).toContain("step === 0 ? covenantAccepted");
    expect(onboarding).toContain("if (!covenantAccepted) return;");
    expect(onboarding).toContain("disabled={saving || !covenantAccepted");
  });

  it("carries the §5 covenant wording", () => {
    expect(onboarding).toContain("I am volunteering to help a neighbor");
    expect(onboarding).toContain("Niakofa is not my employer and does not hire me");
    expect(onboarding).toContain("I will not be paid for");
    expect(onboarding).toContain("I expect no payment, and nobody owes me payment");
    expect(onboarding).toContain("I can accept");
    expect(onboarding).toContain("or decline any request, and stop helping at any time");
    expect(onboarding).toContain("submit the receipt for reimbursement of that cost");
    expect(onboarding).toContain("never payment for my time");
  });

  it("requires an explicit checkbox affirmation", () => {
    expect(onboarding).toContain(
      "I understand and agree to the Helper Covenant — I am volunteering,",
    );
    expect(onboarding).toContain("and I expect no payment for helping.");
  });

  it("does not present the covenant as waiving legal rights", () => {
    expect(onboarding).toContain("It does not waive");
    expect(onboarding).toContain("any of your legal rights.");
    expect(onboarding).not.toContain("waive all");
    expect(onboarding).not.toContain("release Niakofa from all liability");
  });
});
