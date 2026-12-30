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

/**
 * Normalize a pathname for public-page matching: shared links and
 * search results arrive as /about/ or /About, which must render the
 * same public page as /about instead of falling through to sign-in.
 * Lowercases and strips trailing slashes; root stays "/".
 */
export function normalizePublicPathname(pathname: string): string {
  const normalized = pathname.toLowerCase().replace(/\/+$/, "");
  return normalized === "" ? "/" : normalized;
}

/** Public slug for a pathname variant, or null when not a public page. */
export function publicPageSlugForPathname(pathname: string): string | null {
  const slug = normalizePublicPathname(pathname).replace(/^\//, "");
  return PUBLIC_PAGE_SLUGS.includes(slug) ? slug : null;
}
