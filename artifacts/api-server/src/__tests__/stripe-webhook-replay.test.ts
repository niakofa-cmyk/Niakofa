import { describe, expect, it } from "@jest/globals";
import * as fs from "node:fs";
import {
  WEBHOOK_PROCESSED_STATUS,
  isProcessedWebhookReplay,
  priorWebhookStatusFromResult,
} from "../lib/stripe-webhook-replay.js";

/**
 * Webhook-replay contract: Stripe delivers at-least-once, so the same event
 * id can be delivered again after the handler already succeeded. The route
 * records deliveries in stripe_webhook_events; a duplicate whose prior row
 * is already 'processed' must be acknowledged without re-running any
 * financial side effects, while 'received'/'failed' rows (Stripe's retry
 * path after a 500) and missing rows must still process.
 */
describe("isProcessedWebhookReplay", () => {
  it("skips only the terminal processed state", () => {
    expect(WEBHOOK_PROCESSED_STATUS).toBe("processed");
    expect(isProcessedWebhookReplay("processed")).toBe(true);
  });

  it("reprocesses received and failed deliveries (Stripe retry path)", () => {
    expect(isProcessedWebhookReplay("received")).toBe(false);
    expect(isProcessedWebhookReplay("failed")).toBe(false);
  });

  it("reprocesses when there is no prior row or the status is unknown", () => {
    expect(isProcessedWebhookReplay(null)).toBe(false);
    expect(isProcessedWebhookReplay(undefined)).toBe(false);
    expect(isProcessedWebhookReplay("")).toBe(false);
    expect(isProcessedWebhookReplay("PROCESSING")).toBe(false);
  });
});

describe("priorWebhookStatusFromResult", () => {
  it("reads processing_status from the { rows } driver shape", () => {
    expect(
      priorWebhookStatusFromResult({ rows: [{ processing_status: "processed" }] }),
    ).toBe("processed");
  });

  it("reads processing_status from a bare row array", () => {
    expect(priorWebhookStatusFromResult([{ processing_status: "failed" }])).toBe("failed");
  });

  it("returns null for empty or malformed results", () => {
    expect(priorWebhookStatusFromResult({ rows: [] })).toBeNull();
    expect(priorWebhookStatusFromResult([])).toBeNull();
    expect(priorWebhookStatusFromResult(null)).toBeNull();
    expect(priorWebhookStatusFromResult({ rows: [{ processing_status: 42 }] })).toBeNull();
    expect(priorWebhookStatusFromResult({})).toBeNull();
  });
});

describe("stripe webhook route wiring", () => {
  const src = fs.readFileSync(new URL("../routes/stripe.ts", import.meta.url), "utf8");
  const webhook = src.slice(
    src.indexOf('"/stripe/webhook"'),
    src.indexOf('"/stripe/payment-intent"'),
  );

  it("checks the prior delivery status before recording receipt and processing", () => {
    expect(webhook).toContain("isProcessedWebhookReplay");
    expect(webhook).toContain("priorWebhookStatusFromResult");
    expect(webhook.indexOf("isProcessedWebhookReplay")).toBeLessThan(
      webhook.indexOf("INSERT INTO stripe_webhook_events"),
    );
    expect(webhook).toContain("FROM stripe_webhook_events");
    expect(webhook).toContain("stripe_event_id = ${event.id}");
  });

  it("acknowledges a processed replay without re-running the handler", () => {
    expect(webhook).toContain("duplicate: true");
    expect(webhook.indexOf("duplicate: true")).toBeLessThan(webhook.indexOf("switch (event.type)"));
  });

  it("keeps the audit read non-blocking so a diagnostic failure cannot drop a financial event", () => {
    expect(webhook).toContain("Stripe webhook replay check failed");
  });
});
