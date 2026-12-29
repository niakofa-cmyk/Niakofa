import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const app = read("../../App.tsx");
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

test("terms/privacy share one copy source between modal and public pages", () => {
  assert.match(login, /<TermsContent \/>/);
  assert.match(login, /<PrivacyContent \/>/);
  assert.match(pages, /<TermsContent \/>/);
  assert.match(pages, /<PrivacyContent \/>/);
  assert.match(legal, /Last updated: July 2026/);
});

test("public copy makes no monitoring or response-time promises", () => {
  assert.doesNotMatch(pages, /within 24 hours|respond within|monitored|guarantee[sd]? (a )?response/i);
  assert.match(pages, /not an emergency service/);
  assert.doesNotMatch(pages, /mailto:/);
  assert.match(pages, /OWNER TO CONFIRM/);
  assert.match(pages, /cancellation and refund rules are in effect now/i);
  assert.match(pages, /platform fee is \$0/);
});

test("branded 404 links public pages", () => {
  const notFound = read("../../pages/not-found.tsx");
  assert.match(notFound, /Niakofa/);
  assert.match(notFound, /find that page/);
  assert.match(notFound, /\/how-it-works/);
  assert.match(notFound, /<PublicFooterNav \/>/);
});
