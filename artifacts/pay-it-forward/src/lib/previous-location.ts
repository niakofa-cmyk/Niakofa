/**
 * Last non-Messages in-app location, so the Messages "Back to Niakofa app"
 * control returns to the tab/screen the user actually came from (e.g.
 * Exchange) instead of always dumping them on the root map.
 *
 * The app shell records every location change; Messages surfaces
 * (/messages, /diaspora/messages) never overwrite the stored value, so the
 * previous screen survives entering and moving around inside Messages.
 * Values pass through safeReturnTo's allowlist on both write and read, so a
 * tampered storage value can never bounce the user off-site or into an
 * auth loop. Session-scoped: a fresh tab that lands directly on Messages
 * has no previous location and falls back to "/".
 */
import { safeReturnTo } from "./return-to";

const STORAGE_KEY = "niakofa_previous_location";

export interface LocationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): LocationStorage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function pathnameOf(path: string): string {
  const queryIndex = path.indexOf("?");
  return (queryIndex === -1 ? path : path.slice(0, queryIndex)).replace(/\/+$/, "") || "/";
}

export function isMessagesLocation(candidate: unknown): boolean {
  const safe = safeReturnTo(candidate);
  if (!safe) return false;
  const pathname = pathnameOf(safe);
  return pathname === "/messages" || pathname === "/diaspora/messages" || pathname.startsWith("/messages/");
}

/**
 * Record a location change. Non-Messages, allowlisted locations become the
 * stored previous location; Messages locations and invalid values leave
 * the stored value untouched.
 */
export function noteLocationChange(candidate: unknown, storage: LocationStorage | null = defaultStorage()): string | null {
  const safe = safeReturnTo(candidate);
  if (!safe || isMessagesLocation(safe)) return null;
  try {
    storage?.setItem(STORAGE_KEY, safe);
  } catch {
    // Storage unavailable (private mode): Back falls back to "/".
  }
  return safe;
}

/** The last recorded non-Messages location, or null when none is known. */
export function previousLocation(storage: LocationStorage | null = defaultStorage()): string | null {
  let raw: string | null = null;
  try {
    raw = storage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
  const safe = safeReturnTo(raw);
  if (!safe || isMessagesLocation(safe)) return null;
  return safe;
}

/** Where a "Back to Niakofa app" control should go: previous screen, else home. */
export function backToAppTarget(storage: LocationStorage | null = defaultStorage()): string {
  return previousLocation(storage) ?? "/";
}
