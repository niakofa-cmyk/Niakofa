import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { expect } from "expect";
import { paymentPromptKind } from "../payment-due";

const request = { requester_id: 7, status: "claimed", payment_type: "immediate", pay_it_forward_amount: 12, urgency: "emergency" };
const page = (name: string) => readFileSync(new URL(`../../pages/${name}.tsx`, import.meta.url), "utf8");

describe("paymentPromptKind", () => {
  it("prompts the requester of a claimed emergency Pay Now request", () => {
    expect(paymentPromptKind(request, 7)).toBe("emergency");
  });

  it("prompts the requester of a request held for payment", () => {
    expect(paymentPromptKind({ ...request, status: "pending_payment", urgency: "medium" }, 7)).toBe("go_live");
  });

  it("never prompts the helper, a stranger or a signed-out viewer", () => {
    for (const userId of [9, null, undefined]) {
      expect(paymentPromptKind(request, userId)).toBe(null);
      expect(paymentPromptKind({ ...request, status: "pending_payment" }, userId)).toBe(null);
    }
  });

  it("does not prompt for other live request types", () => {
    expect(paymentPromptKind({ ...request, urgency: "medium" }, 7)).toBe(null);
    expect(paymentPromptKind({ ...request, payment_type: "goodwill" }, 7)).toBe(null);
    expect(paymentPromptKind({ ...request, pay_it_forward_amount: null }, 7)).toBe(null);
  });

  it("is rendered on detail and tracking, never on the helper's active job screen", () => {
    expect(page("request-detail")).toContain("<PaymentPrompt");
    expect(page("request-track")).toContain("<PaymentPrompt");
    expect(page("request-active")).not.toContain("PaymentPrompt");
  });
});
