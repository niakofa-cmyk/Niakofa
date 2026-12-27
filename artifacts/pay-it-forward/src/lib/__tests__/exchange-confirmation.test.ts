import { describe, test } from "node:test";
import * as assert from "node:assert";
import { exchangeWaitingConfirmationLabel } from "../exchange-confirmation";

describe("exchangeWaitingConfirmationLabel", () => {
  test("names the post owner when only the responder confirmed", () => {
    assert.equal(
      exchangeWaitingConfirmationLabel({ buyer_confirmed_at: "2026-12-27T00:00:00Z", seller_name: "Maya" }),
      "The responder has confirmed the handoff. Waiting for Maya (post owner) to confirm.",
    );
  });
  test("names the responder when only the owner confirmed", () => {
    assert.equal(
      exchangeWaitingConfirmationLabel({ seller_confirmed_at: "2026-12-27T00:00:00Z", buyer_name: "Theo" }),
      "The post owner has confirmed the handoff. Waiting for Theo (responder) to confirm.",
    );
  });
  test("falls back to role without names and is null otherwise", () => {
    assert.match(exchangeWaitingConfirmationLabel({ buyer_confirmed_at: "x" }) ?? "", /the post owner/);
    assert.equal(exchangeWaitingConfirmationLabel({}), null);
    assert.equal(exchangeWaitingConfirmationLabel({ buyer_confirmed_at: "x", seller_confirmed_at: "y" }), null);
  });
});
