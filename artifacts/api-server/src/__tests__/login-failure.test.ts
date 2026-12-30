import { promises as fs } from "node:fs";
import { describe, expect, it } from "@jest/globals";
import {
  accountHasPasswordHash,
  invalidLoginFailure,
  INVALID_LOGIN_ERROR,
  INVALID_LOGIN_STATUS,
} from "../lib/login-failure";

/**
 * Login enumeration contract: POST /users/login used to return distinct
 * 403 error_codes (GOOGLE_ACCOUNT_USE_OAUTH / LEGACY_PASSWORD_REQUIRED)
 * for no-password-hash accounts BEFORE any password verification, so an
 * unauthenticated caller with only an email address learned that the
 * account existed and which sign-in type it used. Every pre-verification
 * failure now returns the same generic 401 body as an unknown email.
 */
describe("invalidLoginFailure", () => {
  it("is a generic 401 with no error_code or account detail", () => {
    expect(INVALID_LOGIN_STATUS).toBe(401);
    expect(invalidLoginFailure()).toEqual({ error: INVALID_LOGIN_ERROR });
    expect(invalidLoginFailure().error).toBe("Invalid email or password.");
    expect(JSON.stringify(invalidLoginFailure())).not.toContain("error_code");
  });
});

describe("accountHasPasswordHash", () => {
  it("is false for legacy and OAuth-only account shapes", () => {
    expect(accountHasPasswordHash({ password_hash: null })).toBe(false);
    expect(accountHasPasswordHash({ password_hash: undefined })).toBe(false);
    expect(accountHasPasswordHash({})).toBe(false);
    expect(accountHasPasswordHash(null)).toBe(false);
    expect(accountHasPasswordHash(undefined)).toBe(false);
  });

  it("is true when a password hash exists", () => {
    expect(accountHasPasswordHash({ password_hash: "$2b$12$hash" })).toBe(true);
  });
});

describe("login route wiring", () => {
  it("returns the generic failure for unknown email and no-hash accounts alike", async () => {
    const route = await fs.readFile(new URL("../routes/users.ts", import.meta.url), "utf8");
    const loginStart = route.indexOf('router.post("/users/login"');
    const loginEnd = route.indexOf('router.post("/users/register"');
    const login = route.slice(loginStart, loginEnd);
    expect(login).toContain("accountHasPasswordHash(user)");
    expect(login).toContain("invalidLoginFailure()");
    expect(login).not.toContain("GOOGLE_ACCOUNT_USE_OAUTH");
    expect(login).not.toContain("LEGACY_PASSWORD_REQUIRED");
  });

  it("keeps LEGACY_PASSWORD_REQUIRED only on the authenticated change-password route", async () => {
    const route = await fs.readFile(new URL("../routes/users.ts", import.meta.url), "utf8");
    const occurrences = route.split("LEGACY_PASSWORD_REQUIRED").length - 1;
    // One in the change-password handler (session-proven, safe) and one
    // in its explanatory comment above set-initial-password.
    expect(occurrences).toBe(2);
    const changePw = route.slice(route.indexOf('"/users/:id/change-password"'));
    expect(changePw).toContain("LEGACY_PASSWORD_REQUIRED");
  });
});
