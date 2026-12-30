import { describe, expect, it } from "@jest/globals";
import * as fs from "node:fs";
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
 * per-code attempt cap. Now: crypto.randomInt generation, only a
 * SHA-256 digest is stored, constant-time verification (with a legacy
 * plaintext fallback so codes emailed minutes before the deploy still
 * work), and the code is burned after MAX_RESET_CODE_ATTEMPTS misses.
 */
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
    const stored = hashPasswordResetCode("123456");
    expect(stored.startsWith("sha256:")).toBe(true);
    expect(stored).not.toContain("123456");
    expect(isHashedResetCode(stored)).toBe(true);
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
