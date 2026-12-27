/**
 * Active-state rules for the shared sidebar/drawer navigation.
 *
 * Home, Moments, People, Exchange, and Resources all live under
 * /community, so a plain prefix match for the secondary "Community"
 * item double-highlighted it alongside whichever primary item was
 * actually open (and Home double-highlighted with Resources, which is
 * the same pathname with a query string). Exactly one item should
 * read as current — aria-current="page" depends on it too.
 */

function searchParam(name: string, search: string | null | undefined): string | null {
  const query = search ?? (typeof window === "undefined" ? null : window.location.search);
  return query == null ? null : new URLSearchParams(query).get(name);
}

/** Resources is /community?tab=resources — same pathname as Home. */
export function isResourcesTab(location: string, search?: string | null): boolean {
  return (
    location.startsWith("/community") &&
    (searchParam("tab", search) === "resources" ||
      searchParam("section", search) === "resources")
  );
}

/** Home is exactly /community, unless the Resources tab is open. */
export function isHomeNavActive(location: string, search?: string | null): boolean {
  return location === "/community" && !isResourcesTab(location, search);
}

const PRIMARY_COMMUNITY_SECTIONS = [
  "/community/moments",
  "/community/people",
  "/community/exchange",
];

/**
 * The secondary Community item covers community sub-routes that have
 * no primary nav item of their own (hubs, notifications, …) — never
 * Home itself or a primary section.
 */
export function isCommunityNavActive(location: string, search?: string | null): boolean {
  return (
    location.startsWith("/community/") &&
    !PRIMARY_COMMUNITY_SECTIONS.some((section) => location.startsWith(section)) &&
    !isResourcesTab(location, search)
  );
}
