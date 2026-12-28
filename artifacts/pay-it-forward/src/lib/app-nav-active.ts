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
    (location === "/community" || location.startsWith("/community/")) &&
    (searchParam("tab", search) === "resources" ||
      searchParam("section", search) === "resources")
  );
}

/** Home is the logical home tab only — ?tab=exchange is Exchange, not Home. */
export function isHomeNavActive(location: string, search?: string | null): boolean {
  return logicalPrimaryTab(location, search) === "home";
}

export type LogicalPrimaryTab = "home" | "moments" | "people" | "exchange" | "profile";

const COMMUNITY_SECTION_TO_TAB: Record<string, LogicalPrimaryTab | null> = {
  home: "home", moments: "moments", people: "people", exchange: "exchange",
  stories: "moments", // legacy alias, canonicalized to Moments by the router
  spirals: null, hubs: null, more: null, requests: null, services: null,
  circles: null, media: null, resources: null, pool: null,
};

/**
 * Route/query contract (shell PR1): pathname + validated query -> exactly
 * one logical primary tab, or null when no primary tab is current.
 * Pathname section wins over ?tab=/?section= (matching community.tsx);
 * malformed section values fall back to Home, as the Community screen does.
 * Segment boundaries are exact: /communityXYZ and /profileXYZ match nothing.
 */
export function logicalPrimaryTab(location: string, search?: string | null): LogicalPrimaryTab | null {
  if (location === "/profile" || location.startsWith("/profile/")) return "profile";
  if (location !== "/community" && !location.startsWith("/community/")) return null;
  const section = location === "/community"
    ? searchParam("tab", search) ?? searchParam("section", search) ?? "home"
    : location.slice("/community/".length).split("/")[0];
  return section in COMMUNITY_SECTION_TO_TAB ? COMMUNITY_SECTION_TO_TAB[section] : "home";
}

/** Primary tab path -> logical tab, for tab-bar active state. */
export function isPrimaryTabPathActive(tabPath: string, location: string, search?: string | null): boolean {
  const tab = logicalPrimaryTab(location, search);
  return tab !== null && PRIMARY_TAB_PATHS[tab] === tabPath;
}

const PRIMARY_TAB_PATHS: Record<LogicalPrimaryTab, string> = {
  home: "/community", moments: "/community/moments", people: "/community/people",
  exchange: "/community/exchange", profile: "/profile",
};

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
    !PRIMARY_COMMUNITY_SECTIONS.some((section) => location === section || location.startsWith(`${section}/`)) &&
    !isResourcesTab(location, search)
  );
}
