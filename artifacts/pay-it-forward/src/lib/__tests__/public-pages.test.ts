import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const app = read("../../App.tsx");
const communityPage = read("../../pages/community.tsx");
const appContext = read("../AppContext.tsx");
const publicPaths = read("../public-paths.ts");
const login = read("../../pages/login.tsx");
const pages = read("../../pages/public-pages.tsx");
const legal = read("../../components/LegalContent.tsx");
const sitemap = read("../../../public/sitemap.xml");

const SLUGS = ["about", "how-it-works", "help", "safety", "support", "terms", "privacy"];

test("public pages bypass auth and are linked from login footer + sitemap", () => {
  // One shared list (lib/public-paths) drives routing AND the
  // redirect-to-login exemption; when AppContext kept its own list the
  // public pages rendered and were then bounced to /login signed out.
  assert.match(app, /PUBLIC_PAGE_SLUGS/, "App routes public slugs from the shared list");
  assert.match(appContext, /PUBLIC_PAGE_PATHS/, "AppContext exempts the shared public paths");
  assert.match(appContext, /\.\.\.PUBLIC_PAGE_PATHS/, "redirect exemption spreads the shared list");
  for (const slug of SLUGS) {
    assert.match(publicPaths, new RegExp(`"/${slug}"`), `shared list routes /${slug} publicly`);
    assert.match(pages, new RegExp(`href: "/${slug}"`), `footer nav links /${slug}`);
    assert.match(sitemap, new RegExp(`https://www\\.niakofa\\.com/${slug}<`), `sitemap lists /${slug}`);
  }
  assert.match(login, /<PublicFooterNav \/>/);
  // Owner decision 2026-12-29: no public fictional Stories article page.
  // Community memory is aggregated from existing in-app features with
  // consent instead (docs/COMMUNITY_MEMORY_AGGREGATE_CONSENT_PLAN.md).
  // This does not affect the authenticated community stories/Sparks API.
  assert.doesNotMatch(pages, /the-map-remembers|href: "\/stories"/);
  assert.doesNotMatch(app, /"stories"\]/);
});

test("unknown in-app URLs render the branded 404, not a default surface", () => {
  // Top-level unknowns: the AppShell Switch ends in a pathless fallback
  // route to the branded NotFound page (not the map at "/").
  assert.match(app, /<Route component=\{NotFound\} \/>/, "AppShell Switch falls back to the branded 404");
  assert.match(app, /const NotFound\s*=\s*lazy\(\(\) => import\("@\/pages\/not-found"\)\)/, "NotFound is the branded 404 page");
  // /community/:section used to normalize ANY unknown section to "home" and
  // render the community home feed. An explicit unknown path section must
  // 404 instead; valid sections and legacy aliases are untouched.
  assert.match(communityPage, /const isUnknownPathSection = Boolean\(/, "community page computes the unknown-section guard");
  assert.match(communityPage, /params\.section !== "messages"/, "messages keeps its redirect to /messages");
  assert.match(communityPage, /!COMMUNITY_SECTIONS\.has\(compatibleSection as CommunityNavKey\)/, "guard keys off the known-section set");
  assert.match(communityPage, /if \(isUnknownPathSection\) return <NotFound \/>;/, "unknown community section renders the branded 404");
  for (const section of ["home", "moments", "spirals", "people", "exchange", "stories", "circles"]) {
    assert.match(communityPage, new RegExp(`"${section}",`), `valid section ${section} still routes`);
  }
});

test("terms/privacy share one copy source between modal and public pages", () => {
  assert.match(login, /<TermsContent \/>/);
  assert.match(login, /<PrivacyContent \/>/);
  assert.match(pages, /<TermsContent \/>/);
  assert.match(pages, /<PrivacyContent \/>/);
  assert.match(legal, /Version: 1\.0 · Last updated: December 31, 2026/);
  assert.doesNotMatch(legal, /July 2026/);
});

test("canonical framing leads the login tagline and the How It Works intro", () => {
  // Owner framing locked 2026-12-30: "neighbors who trust each other" is
  // the plain-language framing, placed on the login tagline and as the
  // lead of How It Works (which shares the About page intro/body).
  assert.match(login, /Neighbors who trust each other\./, "login tagline carries the framing");
  assert.match(pages, /Niakofa is neighbors who trust each other/, "How It Works lead carries the framing");
});

test("public copy makes no monitoring or response-time promises", () => {
  assert.doesNotMatch(pages, /within 24 hours|respond within|monitored|guarantee[sd]? (a )?response/i);
  assert.match(pages, /not an emergency service/);
  assert.doesNotMatch(pages, /mailto:/);
  // Owner decided the legal placeholders 2026-12-31: version 1.0 dated
  // December 31, 2026, support@niakofa.com as the contact (privacy@ is
  // an alias of the same mailbox). No placeholder may come back.
  assert.doesNotMatch(pages, /OWNER TO CONFIRM/);
  assert.match(pages, /Version: 1\.0 · Last updated: December 31, 2026/);
  assert.match(pages, /support@niakofa\.com/);
  assert.match(pages, /privacy@niakofa\.com/);
  assert.match(pages, /cancellation and refund rules are in effect now/i);
  // Free mutual-aid model adopted 2026-12-31 superseded the paid-model
  // "platform fee is $0" line: help is free, so there is no fee to quote.
});

test("branded 404 links public pages", () => {
  const notFound = read("../../pages/not-found.tsx");
  assert.match(notFound, /Niakofa/);
  assert.match(notFound, /find that page/);
  assert.match(notFound, /\/how-it-works/);
  assert.match(notFound, /<PublicFooterNav \/>/);
});

test("public page variants normalize trailing slash and case", () => {
  // /about/ and /About rendered sign-in signed out while /about worked:
  // App slug lookup and AppContext exemption both compared raw paths.
  assert.match(publicPaths, /export function normalizePublicPathname/);
  assert.match(publicPaths, /export function publicPageSlugForPathname/);
  assert.match(publicPaths, /toLowerCase\(\)\.replace\(\/\\\/\+\$\/, ""\)/);
  assert.match(app, /publicPageSlugForPathname\(normalizedPathname\)/);
  assert.match(appContext, /normalizePublicPathname\(location\)/);
  assert.match(appContext, /normalizedLocation === p/);
});

test("terms carry no paid-model language: no guaranteed minimums or tips (§11 item 2.6)", () => {
  // Legacy-money disposition, slice 1: the Terms' section 5 used to say
  // "Guaranteed minimums and tips are facilitated by the platform" — under
  // the adopted free mutual-aid model there are no guaranteed minimums and
  // no tips, and help is never paid. The cost fund repays documented
  // out-of-pocket costs only, on approval under its written policy.
  assert.doesNotMatch(legal, /Guaranteed minimums and tips are facilitated/);
  assert.doesNotMatch(legal, /Payments & Pay It Forward/);
  assert.match(legal, /Help &amp; the Community Cost Fund/);
  assert.match(legal, /helpers are volunteers, are never paid for their time/);
  assert.match(legal, /no payment, tip, or guaranteed minimum is promised or owed/);
  assert.match(legal, /documented out-of-pocket costs of helping/);
  assert.match(legal, /approved under the fund&apos;s written policy/);
  assert.match(legal, /is never payment for time, and is not promised or owed/);
});

test("public pitch copy is mutual-aid, never paid-help (free mutual-aid design §11.2)", () => {
  // Adopted 2026-12-31: help is given freely; gratitude goes to the pool in
  // the helper's honor. The public About/Help pages and the helper pitch on
  // login/profile must not promise pay or earnings for helping.
  const profile = read("../../pages/profile.tsx");
  assert.match(pages, /Help on Niakofa is given freely/);
  assert.match(pages, /in your helper's honor/);
  assert.match(pages, /Nobody earns or is promised pay for helping/);
  assert.doesNotMatch(pages, /Pay Now pays your helper directly/);
  assert.doesNotMatch(pages, /helpers keep 100% of the accepted compensation/);
  assert.doesNotMatch(login, /get paid for completed help/);
  assert.match(login, /help is given freely, never for pay/);
  assert.doesNotMatch(profile, /help requests and get paid/);
  assert.match(profile, /helping is voluntary and\s+unpaid/);
});
