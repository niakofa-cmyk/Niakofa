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
