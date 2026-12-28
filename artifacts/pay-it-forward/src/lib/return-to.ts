/**
 * Safe internal return-to preservation for deep links that arrive while
 * signed out or pending approval (e.g. a notification tap opening
 * /messages?mode=direct&conversation=9). The destination is captured before
 * login, kept (not consumed) while the account is pending/denied, and
 * consumed exactly once when the user reaches the approved app.
 *
 * Only allowlisted internal path+query values are ever stored or returned:
 * absolute URLs, protocol-relative URLs, backslashes, encoded/traversal
 * segments, and auth-loop routes (/login, /pending-approval, /onboarding)
 * are rejected, so a crafted link can never bounce a freshly signed-in
 * user off-site or into a redirect loop.
 */

const STORAGE_KEY = "niakofa_return_to";
const MAX_LENGTH = 512;

// Pilot/launch surfaces a deep link may legitimately target. A path matches
// when it equals a prefix or continues below it at a segment boundary.
const ALLOWED_PREFIXES = [
  "/messages",
  "/diaspora/messages",
  "/community",
  "/notifications",
  "/request",
  "/requests",
  "/wallet",
  "/profile",
  "/settings",
  "/dashboard",
  "/helper",
  "/helper-dashboard",
  "/helper-onboarding",
  "/parks",
  "/civic-needs",
  "/civic-portal",
  "/civic-task-nav",
  "/business/apply",
  "/gov-sponsor/apply",
  "/recurring",
  "/admin",
  "/status",
  "/cancellation-terms",
] as const;

const BLOCKED_PATHS = new Set(["/login", "/pending-approval", "/onboarding"]);

/**
 * Canonicalize a legacy direct-message notification URL
 * (/messages/direct/:id, stored by older notifications) to the canonical
 * messages surface. Returns null for anything else.
 */
export function canonicalizeLegacyDirectMessageUrl(candidate: unknown): string | null {
  if (typeof candidate !== "string") return null;
  const match = /^\/messages\/direct\/(\d+)\/?(?:\?.*)?$/.exec(candidate.trim());
  if (!match) return null;
  return `/messages?mode=direct&conversation=${match[1]}`;
}

/**
 * Validate a candidate return-to value. Returns the sanitized internal
 * path+query, or null when the value is not a safe allowlisted destination.
 */
export function safeReturnTo(candidate: unknown): string | null {
  if (typeof candidate !== "string") return null;
  const value = candidate.trim();
  if (!value || value.length > MAX_LENGTH) return null;
  // Internal absolute path only: no scheme, no protocol-relative host,
  // no backslash tricks, no whitespace/control characters, no hash.
  if (!value.startsWith("/") || value.startsWith("//")) return null;
  if (/[\\\s\u0000-\u001f\u007f#]/.test(value)) return null;

  const legacy = canonicalizeLegacyDirectMessageUrl(value);
  if (legacy) return legacy;

  const queryIndex = value.indexOf("?");
  const pathname = (queryIndex === -1 ? value : value.slice(0, queryIndex)).replace(/\/+$/, "") || "/";
  const rawQuery = queryIndex === -1 ? "" : value.slice(queryIndex + 1);

  if (BLOCKED_PATHS.has(pathname)) return null;
  // Plain route segments only — rejects %-encoding, dot segments, and
  // anything that could be reinterpreted by a downstream router.
  if (!/^\/[A-Za-z0-9\-._~]+(?:\/[A-Za-z0-9\-._~]+)*$/.test(pathname) && pathname !== "/") return null;
  if (pathname.split("/").some((segment) => segment === "." || segment === "..")) return null;
  if (pathname !== "/" && !ALLOWED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
    return null;
  }

  // Re-serialize the query so only well-formed key=value pairs survive.
  const query = new URLSearchParams(rawQuery).toString();
  return query ? `${pathname}?${query}` : pathname;
}

function sessionStore(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

/** Store a validated return-to destination. Invalid values are ignored. */
export function rememberReturnTo(candidate: unknown): string | null {
  const safe = safeReturnTo(candidate);
  if (!safe || safe === "/") return null;
  try {
    sessionStore()?.setItem(STORAGE_KEY, safe);
  } catch {
    // Storage unavailable (private mode): login still works, just lands home.
  }
  return safe;
}

/**
 * Capture the current deep link (path+query) before login/pending gates
 * replace the screen. Auth-loop routes and the home route capture nothing.
 * An explicit ?returnTo=/?next= on the login URL is honored when valid.
 */
export function captureReturnToFromLocation(): string | null {
  if (typeof window === "undefined") return null;
  const { pathname, search } = window.location;
  if (BLOCKED_PATHS.has(pathname.replace(/\/+$/, "") || "/")) {
    const params = new URLSearchParams(search);
    return rememberReturnTo(params.get("returnTo") ?? params.get("next"));
  }
  return rememberReturnTo(`${pathname}${search}`);
}

/** Read the stored destination without consuming it (pending gate). */
export function peekReturnTo(): string | null {
  try {
    return safeReturnTo(sessionStore()?.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

/** Read and clear the stored destination (approved app entry). */
export function consumeReturnTo(): string | null {
  const safe = peekReturnTo();
  try {
    sessionStore()?.removeItem(STORAGE_KEY);
  } catch {
    // Ignore: a stale value is re-validated on every read anyway.
  }
  return safe;
}
