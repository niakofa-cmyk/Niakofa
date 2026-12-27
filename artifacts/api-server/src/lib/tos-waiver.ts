/**
 * Liability / community ToS waiver version — single server-side source.
 *
 * The sensitive-category gates in routes/requests.ts and
 * routes/recurring.ts compare the stored acceptance against this version,
 * and POST /users/me/accept-tos only records acceptance of exactly this
 * version. Keep in sync with CURRENT_TOS_VERSION in the frontend
 * WaiverModal.tsx: when the ToS text changes, bump both strings — old
 * acceptances are then treated as stale and the gates force re-acceptance.
 */
export const CURRENT_TOS_VERSION = "2026-07";

export type TosAcceptanceResult =
  | { ok: true; version: string }
  | { ok: false; error: string };

/**
 * Validate an accept-tos request body. Only the current version may be
 * recorded: accepting an arbitrary client-supplied string let a stale
 * client overwrite a current acceptance with an old version (blocking the
 * member from sensitive categories until they re-accepted), stored
 * unbounded/non-string values in tos_waiver_version, and recorded
 * "acceptance" of versions that never existed.
 */
export function validateTosAcceptance(body: unknown): TosAcceptanceResult {
  const version =
    body != null && typeof body === "object"
      ? (body as { version?: unknown }).version
      : undefined;
  if (typeof version !== "string" || version.length === 0) {
    return { ok: false, error: "version is required" };
  }
  if (version !== CURRENT_TOS_VERSION) {
    return {
      ok: false,
      error:
        "That waiver version is not current. Please review and accept the " +
        "current community liability waiver in the app.",
    };
  }
  return { ok: true, version };
}
