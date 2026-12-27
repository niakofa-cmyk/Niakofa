/**
 * People city resolution.
 *
 * The People surface must agree with the shell/profile place label: the
 * account's own city, with the Fort Worth pilot as the fallback when the
 * account has no city yet. It must never inherit a Diaspora Hub's city
 * (e.g. a New York hub) — Hubs are deferred and are not the member's
 * local community during the pilot.
 */
export const PILOT_CITY = "Fort Worth";

export function resolvePeopleCity(accountCity: string | null | undefined): string {
  return accountCity?.trim() || PILOT_CITY;
}

/** "Fort Worth, TX" and "fort worth" are the same city for filtering. */
export function normalizeCityName(city: string | null | undefined): string {
  return (city ?? "")
    .split(",")[0]
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/**
 * A person belongs in the city list when their listed city matches, or
 * when they have not listed a city yet (unknown is not "another city").
 * A known different city is excluded.
 */
export function personMatchesPeopleCity(
  personCity: string | null | undefined,
  peopleCity: string,
): boolean {
  const normalized = normalizeCityName(personCity);
  if (!normalized) return true;
  return normalized === normalizeCityName(peopleCity);
}
