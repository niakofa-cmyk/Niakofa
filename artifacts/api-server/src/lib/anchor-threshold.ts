import { getSystemSettings } from "./db-helpers";
import { ANCHOR_THRESHOLD_CENTS } from "./sponsor-anchor";

/**
 * Anchor Sponsor threshold configuration (account-labels spec, slice B).
 *
 * The threshold is a per-deployment config value, set from the admin
 * panel's Configure area and stored in system_settings under
 * `anchor_threshold_cents`. ANCHOR_THRESHOLD_CENTS ($250, the fundraising
 * package's anchor floor) is the default until an admin sets another
 * value; a missing, unparsable, or non-positive stored value falls back
 * to the default rather than breaking the anchor computation. Anchor
 * status itself stays COMPUTED from settled, receipt-verified
 * underwriting on every read (lib/sponsor-anchor) — this module only
 * decides what the bar is, never who has cleared it.
 */
export const ANCHOR_THRESHOLD_SETTING_KEY = "anchor_threshold_cents";

/** Sanity bounds for an admin-set threshold: $1.00 to $1,000,000.00. */
export const ANCHOR_THRESHOLD_MIN_CENTS = 100;
export const ANCHOR_THRESHOLD_MAX_CENTS = 100_000_000;

export function parseAnchorThresholdCents(raw: string | undefined | null): number {
  if (raw == null) return ANCHOR_THRESHOLD_CENTS;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : ANCHOR_THRESHOLD_CENTS;
}

export async function getAnchorThresholdCents(): Promise<number> {
  const map = await getSystemSettings([ANCHOR_THRESHOLD_SETTING_KEY]);
  return parseAnchorThresholdCents(map[ANCHOR_THRESHOLD_SETTING_KEY]);
}

/** Validate an admin-supplied threshold for the Configure endpoint. */
export function validateAnchorThresholdInput(body: unknown): {
  ok: boolean;
  thresholdCents?: number;
  error?: string;
} {
  const value = (body as { anchor_threshold_cents?: unknown } | null)?.anchor_threshold_cents;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < ANCHOR_THRESHOLD_MIN_CENTS ||
    value > ANCHOR_THRESHOLD_MAX_CENTS
  ) {
    return {
      ok: false,
      error: `anchor_threshold_cents must be an integer number of cents between ${ANCHOR_THRESHOLD_MIN_CENTS} and ${ANCHOR_THRESHOLD_MAX_CENTS}.`,
    };
  }
  return { ok: true, thresholdCents: value };
}
