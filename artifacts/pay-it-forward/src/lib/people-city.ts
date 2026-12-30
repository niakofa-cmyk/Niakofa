/**
 * People city resolution.
 *
 * The People surface is scoped to the account's own city, which the
 * server now derives from the member's registration / GPS-ping location
 * (location-awareness L1) — never a Diaspora Hub's city (Hubs are
 * deferred and are not the member's local community).
 *
 * When the account has no city yet, there is NO hardcoded fallback city:
 * steering a Dallas (or anywhere) viewer to "Fort Worth" because that
 * was the pilot city showed them the wrong neighbors. An empty result
 * here means "unscoped" — the People view browses approved neighbors
 * without a city filter until the viewer's own city resolves.
 */
export function resolvePeopleCity(accountCity: string | null | undefined): string {
  return accountCity?.trim() ?? "";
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
 * A known different city is excluded. An unscoped (empty) people city
 * matches everyone.
 */
export function personMatchesPeopleCity(
  personCity: string | null | undefined,
  peopleCity: string,
): boolean {
  if (!normalizeCityName(peopleCity)) return true;
  const normalized = normalizeCityName(personCity);
  if (!normalized) return true;
  return normalized === normalizeCityName(peopleCity);
}
