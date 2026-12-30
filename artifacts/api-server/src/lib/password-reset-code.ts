import { createHash, randomInt, timingSafeEqual } from "node:crypto";

/**
 * Password-reset code hardening.
 *
 * The reset flow used to generate its 6-digit code with Math.random()
 * (predictable PRNG) and store it in users.password_reset_code as
 * plaintext, so anyone with read access to the users table — a backup,
 * a log scrape, an over-broad admin export — held every live reset
 * code. Verification also had no per-code attempt cap: the only brake
 * was the per-IP authLimiter, which a distributed attacker rotates
 * around against a 1M-combination code.
 *
 * Now:
 *  - codes come from crypto.randomInt over the full 000000–999999
 *    space (leading zeros included — same 6-digit shape the email and
 *    the login form already use),
 *  - only a SHA-256 digest is stored, prefixed `sha256:` so a stored
 *    value is self-describing and legacy plaintext rows issued before
 *    this change still verify for the remainder of their 15-minute
 *    life instead of breaking mid-flight at deploy,
 *  - verification is constant-time over the digests,
 *  - failed attempts are counted per user; at MAX_RESET_CODE_ATTEMPTS
 *    the route burns the stored code so guessing must start over with
 *    a fresh emailed code.
 *
 * The attempt counter is in-memory, mirroring the per-account login
 * lockout in routes/users.ts (single-instance today; swap for Redis
 * INCR+EXPIRE if the API ever runs multi-instance).
 */

export const RESET_CODE_HASH_PREFIX = "sha256:";
export const MAX_RESET_CODE_ATTEMPTS = 5;

export function generatePasswordResetCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashPasswordResetCode(code: string): string {
  return RESET_CODE_HASH_PREFIX + createHash("sha256").update(code.trim(), "utf8").digest("hex");
}

export function isHashedResetCode(stored: string): boolean {
  return stored.startsWith(RESET_CODE_HASH_PREFIX);
}

function constantTimeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) {
    // Burn a comparison so length mismatch is not a timing oracle.
    timingSafeEqual(ba, ba);
    return false;
  }
  return timingSafeEqual(ba, bb);
}

/**
 * True when `submitted` matches the stored reset-code value. Hashed
 * rows compare digest-to-digest; legacy plaintext rows (issued before
 * hashing shipped, ≤15 min old) compare directly so in-flight resets
 * survive the deploy.
 */
export function passwordResetCodeMatches(stored: string | null | undefined, submitted: string): boolean {
  if (!stored || typeof submitted !== "string") return false;
  const code = submitted.trim();
  if (code.length === 0) return false;
  if (isHashedResetCode(stored)) {
    return constantTimeEqual(stored, hashPasswordResetCode(code));
  }
  return constantTimeEqual(stored, code);
}

// ── Per-user failed-attempt cap ─────────────────────────────────────────────

const failedAttempts = new Map<number, number>();

/** Record one failed verification for `userId`; returns the new count. */
export function recordResetCodeFailure(userId: number): number {
  const next = (failedAttempts.get(userId) ?? 0) + 1;
  failedAttempts.set(userId, next);
  return next;
}

export function resetCodeAttemptsExhausted(userId: number): boolean {
  return (failedAttempts.get(userId) ?? 0) >= MAX_RESET_CODE_ATTEMPTS;
}

/** Clear the counter when a code is consumed, burned, or re-issued. */
export function clearResetCodeAttempts(userId: number): void {
  failedAttempts.delete(userId);
}
