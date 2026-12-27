/**
 * Bounds for helper distance settings, matching the Settings UI inputs
 * (service radius 1-50 mi, max travel 1-100 mi). The settings route
 * previously accepted any value: a negative/zero max_travel_miles made
 * every claim fail the travel check, and an oversized service radius
 * widened nearby-request push targeting far beyond the UI's promise.
 */
export const SERVICE_RADIUS_MILES = { min: 1, max: 50 } as const;
export const MAX_TRAVEL_MILES = { min: 1, max: 100 } as const;

export function isValidMiles(
  value: unknown,
  bounds: { min: number; max: number },
): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= bounds.min &&
    value <= bounds.max
  );
}

/**
 * Languages the Settings switcher can save. The settings route previously
 * silently dropped an unrecognized preferred_language (and spirit_animal /
 * location_marker_style) while still returning 200, so the client toasted
 * "saved" for a choice that never persisted and reverted on next sign-in.
 */
export const VALID_PREFERRED_LANGUAGES = [
  "en", "es", "fr", "pt", "sw", "so", "am", "yo", "ha", "ig", "tw", "wo",
  "ht", "ar", "zu", "pcm", "lg",
] as const;

export function isValidPreferredLanguage(
  value: unknown,
): value is typeof VALID_PREFERRED_LANGUAGES[number] {
  return (
    typeof value === "string" &&
    (VALID_PREFERRED_LANGUAGES as readonly string[]).includes(value)
  );
}
