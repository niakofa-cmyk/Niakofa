import { describe, expect, it } from "@jest/globals";
import * as fs from "node:fs";
import {
  classifyTipKeyReuse,
  isValidTipOperationKey,
} from "../lib/tip-idempotency.js";

/**
 * Duplicate-tip contract: POST /requests/:id/tip-wallet moves wallet balance
 * with no natural state guard, so retries must be keyed. The sender's
 * tip_sent ledger row carries the Idempotency-Key in the transactions
 * table's (user_id, idempotency_key) unique index — no migration needed.
 */
describe("classifyTipKeyReuse", () => {
  it("proceeds when no stored tip carries the key", () => {
    expect(classifyTipKeyReuse(undefined, 42, 500)).toBe("none");
    expect(classifyTipKeyReuse(null, 42, 500)).toBe("none");
  });

  it("replays an identical retry (same request, same amount)", () => {
    expect(classifyTipKeyReuse({ request_id: 42, amount: -5 }, 42, 500)).toBe("replay");
    // Ledger amounts are REAL dollars — cent rounding must not break replay.
    expect(classifyTipKeyReuse({ request_id: 7, amount: -2.5 }, 7, 250)).toBe("replay");
  });

  it("conflicts when the key was spent on another request or amount", () => {
    expect(classifyTipKeyReuse({ request_id: 42, amount: -5 }, 43, 500)).toBe("conflict");
    expect(classifyTipKeyReuse({ request_id: 42, amount: -5 }, 42, 600)).toBe("conflict");
    expect(classifyTipKeyReuse({ request_id: null, amount: -5 }, 42, 500)).toBe("conflict");
  });

  it("bounds the key length like the completion endpoint", () => {
    expect(isValidTipOperationKey("")).toBe(true);
    expect(isValidTipOperationKey("x".repeat(128))).toBe(true);
    expect(isValidTipOperationKey("x".repeat(129))).toBe(false);
  });
});

describe("tip-wallet route wiring", () => {
  const src = fs.readFileSync(new URL("../routes/requests.ts", import.meta.url), "utf8");
  const tipWallet = src.slice(src.indexOf('"/requests/:id/tip-wallet"'));

  it("reads and validates the Idempotency-Key header", () => {
    expect(tipWallet).toContain('req.header("Idempotency-Key")');
    expect(tipWallet).toContain("isValidTipOperationKey");
  });

  it("checks the stored tip_sent row before moving money and answers replays", () => {
    expect(tipWallet).toContain("classifyTipKeyReuse");
    expect(tipWallet).toContain("idempotent_replay: true");
    expect(tipWallet.indexOf("classifyTipKeyReuse")).toBeLessThan(
      tipWallet.indexOf("db.transaction"),
    );
  });

  it("persists the key on both ledger rows so the unique index backstops races", () => {
    expect(tipWallet).toContain("idempotency_key: tipOperationKey || null");
  });

  it("treats a unique-key race as a replay instead of a 500", () => {
    expect(tipWallet).toContain("23505");
  });
});

describe("TipModal wiring", () => {
  const src = fs.readFileSync(
    new URL("../../../pay-it-forward/src/components/TipModal.tsx", import.meta.url),
    "utf8",
  );

  it("sends a stable per-amount Idempotency-Key with the tip", () => {
    expect(src).toContain('"Idempotency-Key"');
    expect(src).toContain("tipKeyFor");
  });
});
