import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";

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
 *  - only a keyed digest is stored: HMAC-SHA256 under SESSION_SECRET
 *    (the server refuses to start without a ≥32-char secret), prefixed
 *    `hmac-sha256:` so a stored value is self-describing. An unsalted
 *    SHA-256 digest over a 1M-code space is offline-reversible from a
 *    leaked table alone; the HMAC is not — reversing it needs the
 *    server secret, which never lives in the database. Rows stored by
 *    the earlier `sha256:` scheme (and legacy plaintext rows before
 *    that) still verify for the remainder of their 15-minute life
 *    instead of breaking mid-flight at deploy. When no secret is
 *    configured (unit tests / dev without SESSION_SECRET) hashing
 *    falls back to the `sha256:` digest — production always has the
 *    secret, because auth middleware throws at load without it,
 *  - verification is constant-time over the digests,
 *  - failed attempts are counted per user; at MAX_RESET_CODE_ATTEMPTS
 *    the route burns the stored code so guessing must start over with
 *    a fresh emailed code.
 *
 * The attempt counter is persistent: it lives in
 * users.password_reset_attempts (migration 0209), incremented
 * atomically by the verify route. It used to be an in-memory Map in
 * this module, which reset every live code's guess budget to zero on
 * any API restart or redeploy — a distributed attacker could regain
 * fresh guesses against the same emailed code just by waiting for (or
 * triggering) a restart. The helpers below are pure functions over the
 * stored count so the route owns the single atomic UPDATE.
 */

export const RESET_CODE_HASH_PREFIX = "sha256:";
export const RESET_CODE_HMAC_PREFIX = "hmac-sha256:";
export const MAX_RESET_CODE_ATTEMPTS = 5;

export function generatePasswordResetCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

function sha256ResetCodeDigest(code: string): string {
  return createHash("sha256").update(code.trim(), "utf8").digest("hex");
}

function hmacResetCodeDigest(code: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(`niakofa:password-reset-code:v2:${code.trim()}`, "utf8")
    .digest("hex");
}

/** A usable server pepper: SESSION_SECRET is required ≥32 chars in prod. */
function resetCodeSecret(secret: string | undefined): string | null {
  return secret && secret.length >= 32 ? secret : null;
}

export function hashPasswordResetCode(
  code: string,
  secret: string | undefined = process.env.SESSION_SECRET,
): string {
  const key = resetCodeSecret(secret);
  if (key) return RESET_CODE_HMAC_PREFIX + hmacResetCodeDigest(code, key);
  return RESET_CODE_HASH_PREFIX + sha256ResetCodeDigest(code);
}

export function isHashedResetCode(stored: string): boolean {
  return stored.startsWith(RESET_CODE_HASH_PREFIX) || stored.startsWith(RESET_CODE_HMAC_PREFIX);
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
export function passwordResetCodeMatches(
  stored: string | null | undefined,
  submitted: string,
  secret: string | undefined = process.env.SESSION_SECRET,
): boolean {
  if (!stored || typeof submitted !== "string") return false;
  const code = submitted.trim();
  if (code.length === 0) return false;
  if (stored.startsWith(RESET_CODE_HMAC_PREFIX)) {
    const key = resetCodeSecret(secret);
    // Fail closed: an HMAC row can only be checked with the server secret.
    if (!key) return false;
    return constantTimeEqual(stored, RESET_CODE_HMAC_PREFIX + hmacResetCodeDigest(code, key));
  }
  if (stored.startsWith(RESET_CODE_HASH_PREFIX)) {
    return constantTimeEqual(stored, RESET_CODE_HASH_PREFIX + sha256ResetCodeDigest(code));
  }
  return constantTimeEqual(stored, code);
}

// ── Per-code failed-attempt cap (persistent, users.password_reset_attempts) ──

/** The count after one more failed verification against the live code. */
export function incrementedResetCodeAttempts(current: number): number {
  return (Number.isFinite(current) && current > 0 ? Math.floor(current) : 0) + 1;
}

/** True once the stored count reaches the cap — the route burns the code. */
export function resetCodeAttemptsReached(attempts: number): boolean {
  return attempts >= MAX_RESET_CODE_ATTEMPTS;
}
