/**
 * Single source of truth for the signed-out public pages.
 *
 * App.tsx routes these slugs to PublicPage, and AppContext must exempt
 * exactly the same paths from its redirect-to-login effect — when the two
 * lists drifted, the public pages rendered and were then immediately
 * bounced to /login for signed-out visitors (footer links, shared links,
 * and search results all appeared broken).
 */
export const PUBLIC_PAGE_PATHS = [
  "/about",
  "/how-it-works",
  "/help",
  "/safety",
  "/support",
  "/terms",
  "/privacy",
] as const;

export const PUBLIC_PAGE_SLUGS: readonly string[] = PUBLIC_PAGE_PATHS.map((p) => p.slice(1));
