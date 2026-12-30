/**
 * Email+password login failures must not enumerate accounts.
 *
 * POST /users/login used to answer three different responses before any
 * password was verified:
 *   - unknown email            → 401 "Invalid email or password."
 *   - Google-only account      → 403 GOOGLE_ACCOUNT_USE_OAUTH
 *   - legacy account (no hash) → 403 LEGACY_PASSWORD_REQUIRED
 * so anyone who knew (or guessed) an email address learned whether an
 * account existed for it and which sign-in type it used, with no proof
 * of possession at all. That contradicts the route's own standing rule
 * for suspension, which is revealed only AFTER a correct password.
 *
 * Now every pre-verification failure — unknown email, wrong password,
 * and both no-password-hash account shapes — returns the exact same
 * status and body. Accounts with no password hash are not locked out:
 * the Forgot-password flow (request code → set-initial-password) works
 * for legacy and Google-only accounts alike, and the login form's
 * generic error points at it and at Continue with Google without
 * confirming which one applies to a given email.
 *
 * The authenticated change-password route still returns
 * LEGACY_PASSWORD_REQUIRED: there the caller holds a valid session for
 * that very account, so the account type is their own information.
 */
export const INVALID_LOGIN_STATUS = 401;
export const INVALID_LOGIN_ERROR = "Invalid email or password.";

export interface LoginFailureBody {
  error: string;
}

/** The one body every failed email+password login returns. */
export function invalidLoginFailure(): LoginFailureBody {
  return { error: INVALID_LOGIN_ERROR };
}

/**
 * Type guard: true when the account row carries a usable password
 * hash. Legacy accounts created before password auth and OAuth-only
 * accounts have none; either shape fails email+password login
 * generically (see above) and neither may be distinguished in the
 * response. The guard narrows `password_hash` to `string` for the
 * bcrypt comparison that follows in the login route.
 */
export function accountHasPasswordHash<T extends { password_hash?: string | null }>(
  user: T | null | undefined,
): user is T & { password_hash: string } {
  return Boolean(user?.password_hash);
}
