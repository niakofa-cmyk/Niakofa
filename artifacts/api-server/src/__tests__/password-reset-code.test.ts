import { describe, expect, it } from "@jest/globals";
import * as fs from "node:fs";
import { createHash } from "node:crypto";
import {
  generatePasswordResetCode,
  hashPasswordResetCode,
  isHashedResetCode,
  passwordResetCodeMatches,
  recordResetCodeFailure,
  resetCodeAttemptsExhausted,
  clearResetCodeAttempts,
  MAX_RESET_CODE_ATTEMPTS,
} from "../lib/password-reset-code.js";

/**
 * Password-reset code contract: codes were generated with Math.random()
 * and stored in users.password_reset_code as plaintext, with no
 * per-code attempt cap. Now: crypto.randomInt generation, only a keyed
 * HMAC-SHA256 digest (server SESSION_SECRET pepper) is stored —
 * an unsalted digest over a 1M space is offline-reversible from a
 * leaked table alone — constant-time verification (earlier `sha256:`
 * rows and legacy plaintext rows still verify for their remaining
 * ≤15-min life), and the code is burned after MAX_RESET_CODE_ATTEMPTS
 * misses.
 */
const TEST_SECRET = "test-session-secret-that-is-at-least-32-chars";
const OTHER_SECRET = "other-session-secret-that-is-at-least-32-chars";
describe("generatePasswordResetCode", () => {
  it("always returns a 6-digit string, leading zeros included", () => {
    for (let i = 0; i < 500; i++) {
      expect(generatePasswordResetCode()).toMatch(/^\d{6}$/);
    }
  });

  it("is not a constant or short cycle", () => {
    const seen = new Set(Array.from({ length: 200 }, () => generatePasswordResetCode()));
    expect(seen.size).toBeGreaterThan(150);
  });
});

describe("hashPasswordResetCode / passwordResetCodeMatches", () => {
  it("stores a prefixed digest, never the code itself", () => {
    // "" forces the no-secret fallback (passing undefined would take the env default).
    const stored = hashPasswordResetCode("123456", "");
    expect(stored.startsWith("sha256:")).toBe(true);
    expect(stored).not.toContain("123456");
    expect(isHashedResetCode(stored)).toBe(true);
  });

  it("defaults to the HMAC scheme when SESSION_SECRET is configured (as in jest setup)", () => {
    expect(hashPasswordResetCode("123456").startsWith("hmac-sha256:")).toBe(true);
  });

  it("with a server secret, stores an HMAC digest a leaked table cannot reverse", () => {
    const stored = hashPasswordResetCode("123456", TEST_SECRET);
    expect(stored.startsWith("hmac-sha256:")).toBe(true);
    expect(stored).not.toContain("123456");
    expect(isHashedResetCode(stored)).toBe(true);
    // Brute-forcing the plain SHA-256 space (the old scheme) finds nothing:
    const plainDigest = createHash("sha256").update("123456", "utf8").digest("hex");
    expect(stored).not.toBe(`sha256:${plainDigest}`);
    expect(stored).not.toBe(`hmac-sha256:${plainDigest}`);
    // The digest is keyed: a different secret yields a different stored value.
    expect(hashPasswordResetCode("123456", OTHER_SECRET)).not.toBe(stored);
  });

  it("verifies HMAC rows only with the same secret, failing closed without one", () => {
    const stored = hashPasswordResetCode("042069", TEST_SECRET);
    expect(passwordResetCodeMatches(stored, "042069", TEST_SECRET)).toBe(true);
    expect(passwordResetCodeMatches(stored, "042069", OTHER_SECRET)).toBe(false);
    expect(passwordResetCodeMatches(stored, "042069", "")).toBe(false);
    expect(passwordResetCodeMatches(stored, "042068", TEST_SECRET)).toBe(false);
  });

  it("still verifies sha256: rows issued before the HMAC scheme shipped", () => {
    const legacy = `sha256:${createHash("sha256").update("654321", "utf8").digest("hex")}`;
    expect(passwordResetCodeMatches(legacy, "654321", TEST_SECRET)).toBe(true);
    expect(passwordResetCodeMatches(legacy, "654322", TEST_SECRET)).toBe(false);
  });

  it("verifies the right code against its digest and rejects others", () => {
    const stored = hashPasswordResetCode("042069");
    expect(passwordResetCodeMatches(stored, "042069")).toBe(true);
    expect(passwordResetCodeMatches(stored, " 042069 ")).toBe(true);
    expect(passwordResetCodeMatches(stored, "42069")).toBe(false);
    expect(passwordResetCodeMatches(stored, "042068")).toBe(false);
    expect(passwordResetCodeMatches(stored, "")).toBe(false);
  });

  it("still verifies legacy plaintext rows issued before hashing shipped", () => {
    expect(passwordResetCodeMatches("654321", "654321")).toBe(true);
    expect(passwordResetCodeMatches("654321", "654322")).toBe(false);
    expect(isHashedResetCode("654321")).toBe(false);
  });

  it("fails closed on a missing stored code", () => {
    expect(passwordResetCodeMatches(null, "123456")).toBe(false);
    expect(passwordResetCodeMatches(undefined, "123456")).toBe(false);
    expect(passwordResetCodeMatches("", "123456")).toBe(false);
  });
});

describe("reset-code attempt cap", () => {
  it("exhausts exactly at MAX_RESET_CODE_ATTEMPTS and clears on reset", () => {
    const userId = 987001;
    clearResetCodeAttempts(userId);
    for (let i = 1; i < MAX_RESET_CODE_ATTEMPTS; i++) {
      expect(recordResetCodeFailure(userId)).toBe(i);
      expect(resetCodeAttemptsExhausted(userId)).toBe(false);
    }
    expect(recordResetCodeFailure(userId)).toBe(MAX_RESET_CODE_ATTEMPTS);
    expect(resetCodeAttemptsExhausted(userId)).toBe(true);
    clearResetCodeAttempts(userId);
    expect(resetCodeAttemptsExhausted(userId)).toBe(false);
  });

  it("tracks users independently", () => {
    clearResetCodeAttempts(987002);
    clearResetCodeAttempts(987003);
    recordResetCodeFailure(987002);
    expect(resetCodeAttemptsExhausted(987003)).toBe(false);
  });
});

describe("users route wiring", () => {
  const src = fs.readFileSync(new URL("../routes/users.ts", import.meta.url), "utf8");

  it("generates with the CSPRNG helper and stores only the digest", () => {
    expect(src).toContain("generatePasswordResetCode()");
    expect(src).toContain("password_reset_code: hashPasswordResetCode(code)");
    expect(src).not.toContain("Math.random() * 900000");
  });

  it("verifies through the digest-aware matcher and burns the code at the cap", () => {
    expect(src).toContain("passwordResetCodeMatches(user.password_reset_code, code)");
    expect(src).toContain("resetCodeAttemptsExhausted(user.id)");
  });
});
