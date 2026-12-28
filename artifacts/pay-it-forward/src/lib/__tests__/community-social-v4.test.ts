import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LEGACY_MOMENTS_ROUTE,
  LEGACY_SPIRALS_ROUTE,
  MOMENTS_ROUTE,
  normalizeCommunitySection,
  SPIRALS_ROUTE,
} from "../../components/community/CommunityMomentsMigration";
import { HOME_REQUEST_CARD_LIMIT, filterHomeRequests } from "../community-home-requests";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const page = fs.readFileSync(path.join(__dirname, "../../pages/community.tsx"), "utf8");
const shell = fs.readFileSync(path.join(__dirname, "../../components/community/CommunitySocialShell.tsx"), "utf8");
const moments = fs.readFileSync(path.join(__dirname, "../../components/community/CommunityMomentsView.tsx"), "utf8");
const migration = fs.readFileSync(path.join(__dirname, "../../components/community/CommunityMomentsMigration.ts"), "utf8");
const more = fs.readFileSync(path.join(__dirname, "../../components/community/CommunityMoreDirectory.tsx"), "utf8");
const feed = fs.readFileSync(path.join(__dirname, "../../components/community/HubCommunityFeedPanel.tsx"), "utf8");
const storyVisual = fs.readFileSync(path.join(__dirname, "../../components/community/CommunityStoryVisual.tsx"), "utf8");
const storyRail = fs.readFileSync(path.join(__dirname, "../../components/community/CommunityStoryRail.tsx"), "utf8");
const storyStyles = fs.readFileSync(path.join(__dirname, "../../components/community/community-story-visual.css"), "utf8");
const homeLaunch = fs.readFileSync(path.join(__dirname, "../../components/community/CommunityHomeLaunchPanel.tsx"), "utf8");
const homeLaunchStyles = fs.readFileSync(path.join(__dirname, "../../components/community/community-home-launch.css"), "utf8");
const riverSliceStyles = fs.readFileSync(path.join(__dirname, "../../components/community/river-community-slice.css"), "utf8");
const patternBand = fs.readFileSync(path.join(__dirname, "../../components/community/RiverPatternBand.tsx"), "utf8");
const bottomNav = fs.readFileSync(path.join(__dirname, "../../components/BottomNav.tsx"), "utf8");
const desktopSidebar = fs.readFileSync(path.join(__dirname, "../../components/DesktopSidebar.tsx"), "utf8");
const mobileDrawer = fs.readFileSync(path.join(__dirname, "../../components/MobileNavDrawer.tsx"), "utf8");
const basicsLocales = fs.readFileSync(path.join(__dirname, "../../locales/basics.ts"), "utf8");
const i18nCatalog = fs.readFileSync(path.join(__dirname, "../../i18n.ts"), "utf8");
const sharedTheme = fs.readFileSync(path.join(__dirname, "../../index.css"), "utf8");
const communityShellStyles = fs.readFileSync(path.join(__dirname, "../../components/community/community-social-v4.css"), "utf8");
const profile = fs.readFileSync(path.join(__dirname, "../../pages/profile.tsx"), "utf8");
const people = fs.readFileSync(path.join(__dirname, "../../components/community/CommunityPeopleView.tsx"), "utf8");
const localeUtils = fs.readFileSync(path.join(__dirname, "../locale-utils.ts"), "utf8");
const app = fs.readFileSync(path.join(__dirname, "../../App.tsx"), "utf8");

function luminance(hex: string): number {
  const channels = hex.slice(1).match(/../g)!.map((channel) => parseInt(channel, 16) / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  const r = channels[0]!;
  const g = channels[1]!;
  const b = channels[2]!;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

function blendHex(foreground: string, background: string, opacity: number): string {
  const front = foreground.slice(1).match(/../g)!.map((channel) => parseInt(channel, 16));
  const back = background.slice(1).match(/../g)!.map((channel) => parseInt(channel, 16));
  return `#${front.map((channel, index) => Math.round(channel * opacity + back[index]! * (1 - opacity))
    .toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

describe("Community Social V4 view boundaries", () => {
  test("canonical Community experience contract preserves the migration architecture", () => {
    const contract = fs.readFileSync(
      path.join(__dirname, "../../components/community/CommunityExperienceContract.ts"),
      "utf8",
    );
    assert.match(contract, /destination: "Moments"/);
    assert.match(contract, /itemSingular: "Spark"/);
    assert.match(contract, /community: "Spirals"/);
    assert.match(contract, /durableNarrative: "Stories"/);
    assert.match(contract, /preservedMemory: "Legacy"/);
    assert.match(contract, /preserveStoryApi: true/);
    assert.match(contract, /preserveAuthenticatedMedia: true/);
    assert.match(contract, /preserveDeepLinks: true/);
    assert.match(contract, /separateNiaAi: true/);
    assert.match(migration, /COMMUNITY_EXPERIENCE/);
  });

  test("Community routes delegate primary destinations to dedicated views", () => {
    assert.match(page, /<CommunityHomeView/);
    assert.match(page, /<CommunityPeopleView/);
    assert.match(page, /<CommunityExchangeView/);
    assert.match(page, /<CommunityHubsView/);
    assert.match(page, /<CommunityMomentsView/);
    assert.match(page, /<CommunityRequestsView/);
  });

  test("Global Village Home actions and cards use live endpoints and existing routes", () => {
    const home = fs.readFileSync(path.join(__dirname, "../../components/community/CommunityHomeView.tsx"), "utf8");
    assert.match(home, /<CommunityHomeLaunchPanel\s*\/>/);
    assert.match(homeLaunch, /useGetRequests\(OPEN_REQUESTS_PARAMS/);
    assert.match(homeLaunch, /getGetRequestsQueryKey\(OPEN_REQUESTS_PARAMS\)/);
    assert.match(homeLaunch, /useGetPoolStats\(/);
    assert.match(homeLaunch, /getGetPoolStatsQueryKey\(\)/);
    assert.match(homeLaunch, /href="\/request\/new"/);
    // Emergency entry must stay visible on hub-resolved Home too, not only
    // in the no-hub empty state, and must carry the 911 disclaimer.
    assert.match(homeLaunch, /data-testid="home-emergency-action"/);
    assert.match(homeLaunch, /href="\/request\/new\?category=emergency&urgency=emergency"/);
    assert.match(homeLaunch, /not an emergency service; call 911 first/);
    assert.match(homeLaunch, /href="\/requests"/);
    assert.match(homeLaunch, /href="\/community\/pool"/);
    assert.match(homeLaunch, /href=\{`\/request\/\$\{request\.id\}\/view`\}/);
    assert.match(homeLaunch, /data-testid="home-open-map"/);
    assert.match(homeLaunch, /href="\/"/);
    assert.match(homeLaunch, /<span lang="zu">/);
    assert.match(homeLaunch, /pool\.pool_health_pct/);
    assert.match(homeLaunch, /role="progressbar"/);
    assert.match(homeLaunch, /aria-pressed=\{categoryFilter === category\}/);
    assert.match(homeLaunch, /exact destinations are limited to the requester, matched helper, and authorized admins/);
    assert.match(shell, /nk-community-brand-line nk-river-brand-line">\{tx\(k\("The Global Village"\)\)\}/);
    assert.doesNotMatch(homeLaunch, /request\.(?:lat|lng|neighborhood|distance_miles)/);
    assert.doesNotMatch(homeLaunch, /request\.(?:trust|points|reward|badge|rank)/i);
    assert.doesNotMatch(homeLaunch, /1284|1500|Grace House|Renée C\./);
  });

  test("Home request filters are category-scoped and use only real request rows", () => {
    const rows = [
      { id: 1, category: "groceries" },
      { id: 2, category: "transportation" },
      { id: 3, category: "groceries" },
      { id: 4, category: "home_repair" },
    ];
    assert.deepEqual(filterHomeRequests(rows, "groceries").map((row) => row.id), [1, 3]);
    assert.deepEqual(filterHomeRequests(rows, "emergency"), []);
    assert.deepEqual(filterHomeRequests(rows, "all").map((row) => row.id), [1, 2, 3]);
    assert.equal(HOME_REQUEST_CARD_LIMIT, 3);
  });

  test("Global Village cards expose loading, error, empty, and responsive accessible states", () => {
    assert.match(homeLaunch, /role="status"/);
    assert.match(homeLaunch, /role="alert"/);
    assert.match(homeLaunch, /No open requests are listed right now/);
    assert.match(homeLaunchStyles, /min-height:\s*44px/);
    assert.match(homeLaunchStyles, /prefers-reduced-motion:\s*reduce/);
    assert.match(homeLaunchStyles, /@media \(min-width: 640px\)/);
    assert.match(homeLaunchStyles, /@media \(max-width: 360px\)/);
  });

  test("Home puts Ask, Offer, Pool, and Emergency before map and request density", () => {
    const ask = homeLaunch.indexOf('data-testid="home-ask-action"');
    const offer = homeLaunch.indexOf('data-testid="home-offer-action"');
    const pool = homeLaunch.indexOf('data-testid="home-pool-card"');
    const emergency = homeLaunch.indexOf('data-testid="home-emergency-action"');
    const activeJob = homeLaunch.indexOf('data-testid="home-active-job"');
    const map = homeLaunch.indexOf('data-testid="home-open-map"');
    const requestFeed = homeLaunch.indexOf('className="gv-open-requests"');
    assert.ok(ask >= 0 && ask < offer && offer < pool && pool < emergency && emergency < map && map < requestFeed);
    assert.ok(activeJob > emergency && activeJob < map);
    assert.match(riverSliceStyles, /\.gv-home-action--emergency\s*\{\s*grid-column:\s*1 \/ -1;/);
    assert.match(homeLaunchStyles, /\.gv-home-active-job\s*\{[\s\S]*?min-height:\s*44px;/);
  });

  test("Community shell and Home share semantic theme tokens in light and dark modes", () => {
    for (const token of ["--gv-canvas", "--gv-surface", "--gv-ink", "--gv-muted", "--gv-border", "--gv-accent"]) {
      assert.match(sharedTheme, new RegExp(`${token}:`));
      assert.ok(homeLaunchStyles.includes(`var(${token})`) || communityShellStyles.includes(`var(${token})`), token);
    }
  });

  test("river design tokens match the approved palette and River Green stays on Offer", () => {
    const tokens = [
      ["--river-navy", "#0B1F33"],
      ["--river-teal", "#0E7C7B"],
      ["--river-cyan", "#1AB6C9"],
      ["--river-mist", "#9FD6EE"],
      ["--river-cream", "#F7F1E3"],
      ["--river-clay", "#C98A4B"],
      ["--river-deep", "#0A4A5A"],
      ["--river-green", "#2F5D4A"],
    ];
    for (const [token, value] of tokens) {
      assert.match(sharedTheme, new RegExp(`${token}:\\s*${value}`));
    }
    assert.doesNotMatch(riverSliceStyles, /#[\da-f]{3,8}\b/i);
    const greenUses = [riverSliceStyles, homeLaunchStyles, bottomNav, desktopSidebar, mobileDrawer]
      .flatMap((source) => source.split("\n"))
      .filter((line) =>
        line.includes("var(--river-green)") || line.includes("47 93 74") || line.includes("#2F5D4A") ||
        line.includes("bg-green-") || line.includes("text-green-"),
      );
    assert.equal(greenUses.length, 2);
    assert.ok(greenUses.every((line) => line.includes(".gv-home-action--offer")));
    assert.doesNotMatch(homeLaunchStyles, /#(?:8bedff|00cfff|2b6bf3|7a4df5)\b/i);
    assert.doesNotMatch(bottomNav, /rgba\(0,212,255|rgba\(239,68,68|bg-green-|text-green-|text-white|bg-black/);
  });

  test("shell and Home color pairings meet WCAG contrast thresholds", () => {
    const navy = "#0B1F33";
    const teal = "#0E7C7B";
    const cyan = "#1AB6C9";
    const mist = "#9FD6EE";
    const cream = "#F7F1E3";
    const clay = "#C98A4B";
    const deep = "#0A4A5A";
    const green = "#2F5D4A";

    for (const [foreground, background] of [
      [navy, cream],
      [deep, cream],
      [navy, mist],
      [deep, mist],
      [cream, deep],
      [mist, deep],
      [navy, clay],
      [green, cream],
      [green, blendHex(green, cream, 0.13)],
      [deep, blendHex(clay, cream, 0.12)],
      [deep, blendHex(teal, cream, 0.12)],
      [deep, blendHex(clay, cream, 0.18)],
    ]) {
      assert.ok(contrastRatio(foreground, background) >= 4.5, `${foreground} on ${background}`);
    }

    assert.ok(contrastRatio(deep, cream) >= 3, "Deep Flow focus indicator on Cream");
    assert.ok(contrastRatio(navy, blendHex(mist, cream, 0.28)) >= 4.5, "Active Job text on its Mist/Cream surface");
    assert.ok(contrastRatio(mist, deep) >= 3, "Mist focus indicator on Deep Flow");
    assert.ok(contrastRatio(mist, blendHex(cyan, deep, 0.19)) >= 3, "Mist icon on active dark navigation");
    assert.ok(contrastRatio(cyan, deep) >= 3, "River Cyan icon/focus on Deep Flow");
    assert.ok(contrastRatio(clay, deep) < 4.5, "Earth Clay is not small text on Deep Flow");
    assert.ok(contrastRatio(mist, teal) >= 3, "Mist focus indicator on the open map navigation button");
    assert.ok(contrastRatio(cream, teal) >= 3, "Cream icon on the open map navigation button");
    assert.ok(contrastRatio(teal, cream) < 4.5);
    assert.ok(contrastRatio(mist, cream) < 4.5);
    assert.ok(contrastRatio(cyan, cream) < 4.5);
    assert.match(riverSliceStyles, /\.nk-river-home \.gv-home-panel__accent \{ color: var\(--river-deep\); \}/);
    assert.match(riverSliceStyles, /\.nk-river-home \.gv-home-action \{[\s\S]*?color: var\(--river-navy\);/);
    assert.match(riverSliceStyles, /\.nk-river-home \.gv-home-action__description,[\s\S]*?color: var\(--river-deep\);/);
    assert.match(riverSliceStyles, /\.nk-river-home \.gv-pool-card__copy,[\s\S]*?color: var\(--river-deep\);/);
    assert.match(riverSliceStyles, /\.nk-river-home \.gv-request-card__meta,[\s\S]*?color: var\(--river-deep\);/);
    assert.match(riverSliceStyles, /\.nk-river-home \.gv-request-card__category \{[^}]*color: var\(--river-deep\);/);
    assert.match(riverSliceStyles, /\.gv-map-strip__copy \.gv-home-panel__eyebrow \{ color: var\(--river-mist\); \}/);
    assert.match(riverSliceStyles, /\.nk-river-desktop \.nk-river-nav-item\[data-active="true"\] svg \{ color: var\(--river-mist\); \}/);
    assert.match(riverSliceStyles, /\.nk-river-mobile-drawer \.nk-river-nav-item\[data-active="true"\] svg \{ color: var\(--river-mist\); \}/);
    assert.match(bottomNav, /aria-expanded=\{mapNavOpen\}/);
    assert.match(bottomNav, /data-open=\{mapNavOpen\}/);
    assert.match(riverSliceStyles, /\.nk-river-map-panel-row \{[\s\S]*?min-height: 44px;/);
    assert.match(riverSliceStyles, /\.nk-river-map-toggle\[data-open="true"\] \{ background: var\(--river-teal\) !important; \}/);
  });

  test("river styling is limited to shared navigation and the active Home canvas", () => {
    assert.match(shell, /data-active-nav=\{active\}/);
    assert.match(riverSliceStyles, /html \.nk-community-v4\.nk-river-shell\[data-active-nav="home"\]/);
    assert.doesNotMatch(riverSliceStyles, /\.nk-river-shell\s*\{[^}]*background:/s);
    assert.match(shell, /nk-river-header/);
    assert.match(bottomNav, /nk-river-bottom/);
    assert.match(desktopSidebar, /nk-river-desktop/);
    assert.match(mobileDrawer, /nk-river-mobile-drawer/);
    assert.doesNotMatch(shell, /Fort Worth/);
    assert.doesNotMatch(desktopSidebar, /\?\? "you"/);
    assert.doesNotMatch(mobileDrawer, /\?\? "you"/);
  });

  test("the locked color-pop master brands shell and Helper Mode returns Home", () => {
    for (const source of [shell, desktopSidebar, bottomNav, homeLaunch, mobileDrawer]) {
      assert.match(source, /src="\/brand\/niakofa-logo-master-128\.webp"/);
    }
    assert.match(shell, /aria-label=\{tx\(k\("Home"\)\)\}/);
    const helperTabs = bottomNav.match(/const HELPER_TABS: Tab\[\] = \[([\s\S]*?)\];/)?.[1] ?? "";
    assert.match(helperTabs, /path: "\/community",\s+icon: House,\s+labelKey: "nav\.home", center: true/);
    assert.doesNotMatch(bottomNav, /__active_job__/);
    assert.match(bottomNav, /if \(tab\.center\) \{[\s\S]*?<img src="\/brand\/niakofa-logo-master-128\.webp"/);
    assert.match(bottomNav, /aria-label=\{t\(tab\.labelKey\)\}/);
    assert.match(i18nCatalog, /home: "Home"/);
    assert.match(i18nCatalog, /home: "Inicio"/);
    assert.match(homeLaunch, /helperModeActive && activeRequestId != null/);
    assert.match(homeLaunch, /href=\{`\/request\/\$\{activeRequestId\}`\}/);
    assert.match(homeLaunch, /aria-label=\{tx\(k\("Return to active job"\)\)\}/);
    assert.match(basicsLocales, /"Return to active job": "Volver al trabajo activo"/);
    assert.match(homeLaunchStyles, /\.gv-home-active-job\s*\{[\s\S]*?min-height:\s*44px;/);
    const sliceSources = [shell, desktopSidebar, bottomNav, homeLaunch, mobileDrawer].join("\n");
    assert.doesNotMatch(sliceSources, /NiakofaRiverMark/);
    assert.match(sharedTheme, /\.nk-river-logo-image\s*\{[\s\S]*?background-color:\s*var\(--river-cream\)/);
    assert.match(riverSliceStyles, /\.nk-river-brand-mark\s*\{[^}]*object-fit:\s*contain;/);
    assert.match(riverSliceStyles, /\.nk-river-brand-mark\s*\{[^}]*background:\s*var\(--river-cream\)/);
    assert.doesNotMatch(riverSliceStyles, /\.nk-river-(?:brand|home)-mark\s*\{[^}]*\b(?:filter|mix-blend-mode):/);
    assert.doesNotMatch(sliceSources, /filter=|mixBlendMode|mix-blend-mode/);
    assert.doesNotMatch(homeLaunch, /1284|1500|Grace House|Renée C\./);
  });

  test("reusable clay pattern bands frame shell and Home edges without covering content", () => {
    assert.equal((patternBand.match(/aria-hidden="true"/g) ?? []).length, 2);
    assert.match(patternBand, /focusable="false"/);
    assert.match(patternBand, /var\(--river-cream\)/);
    assert.match(patternBand, /var\(--river-clay\)/);
    assert.match(patternBand, /var\(--river-navy\)/);
    assert.doesNotMatch(patternBand, /#[\da-f]{3,8}\b|river-green|river-cyan|river-mist|amber|gold/i);
    assert.match(shell, /nk-river-pattern-band--shell-header/);
    assert.match(shell, /nk-river-pattern-band--community-footer/);
    assert.match(bottomNav, /nk-river-pattern-band--mobile-footer/);
    assert.match(homeLaunch, /nk-river-pattern-band--home-header/);
    assert.match(homeLaunch, /nk-river-pattern-band--home-footer/);
    assert.equal((homeLaunch.match(/nk-river-pattern-band--empty/g) ?? []).length, 2);
    assert.match(riverSliceStyles, /\.nk-river-pattern-band\s*\{[\s\S]*?height:\s*7px;[\s\S]*?pointer-events:\s*none;/);
    assert.match(riverSliceStyles, /\.nk-river-pattern-band--home-header\s*\{[\s\S]*?bottom:\s*0;/);
    assert.match(riverSliceStyles, /\.nk-river-pattern-band--community-footer,[\s\S]*?position:\s*absolute;/);
    assert.match(riverSliceStyles, /\.nk-river-home-empty\s*\{[\s\S]*?overflow:\s*hidden;/);
    assert.match(riverSliceStyles, /\.nk-river-home-empty__content\s*\{[\s\S]*?text-align:\s*center;/);
  });

  test("river navigation keeps accessible targets, focus, and reduced-motion support", () => {
    assert.match(bottomNav, /min-h-\[44px\]/);
    assert.match(desktopSidebar, /min-h-11/);
    assert.match(riverSliceStyles, /:focus-visible/);
    assert.match(riverSliceStyles, /\.nk-river-map-toggle:focus-visible\s*\{[\s\S]*?outline-color:\s*var\(--river-deep\);[\s\S]*?inset 0 0 0 3px var\(--river-mist\)/);
    assert.match(riverSliceStyles, /\.nk-river-bottom a:focus-visible \.nk-river-bottom-helper\s*\{[\s\S]*?inset 0 0 0 3px var\(--river-mist\)/);
    assert.match(riverSliceStyles, /prefers-reduced-motion:\s*reduce/);
  });

  test("legacy Build URL opens the canonical Spark Studio composer in Moments", () => {
    assert.match(app, /const \[isBuildRoute\] = useRoute\("\/build"\);/);
    assert.match(app, /if \(isBuildRoute\) return <Redirect to="\/community\/moments\?composer=1&source=camera" replace \/>;/);
  });

  test("Community keeps feed and Requests implementations behind their boundaries", () => {
    assert.doesNotMatch(page, /<HubCommunityFeedPanel/);
    assert.doesNotMatch(page, /<RequestsCenter embedded/);
    assert.match(page, /CommunityMoreDirectory/);
    assert.match(page, /CommunitySpiralsTab/);
  });

  test("dock navigation is Home, Moments, People, Exchange, and Profile", () => {
    const nav = shell.match(/const primaryNav = \[([\s\S]*?)\];/)?.[1] ?? "";
    assert.deepEqual(
      [...nav.matchAll(/label: "([^"]+)"/g)].map((match) => match[1]),
      ["Home", "Moments", "People", "Exchange", "Profile"],
    );
    assert.match(shell, /className="nk-community-dock"/);
    assert.doesNotMatch(shell, /key: "messages" as const/);
    assert.doesNotMatch(shell, /key: "hubs" as const, label: "Hubs"/);
    assert.match(shell, /href: "\/community\/people", label: "People"/);
    assert.match(shell, /href: "\/community\/exchange", label: "Exchange"/);
    for (const path of [
      "/community/hubs",
      "/community/requests",
      "/community/services",
      "/community/spirals",
      "/community/media",
      "/diaspora",
      "/diaspora/family",
      "/diaspora/timeline",
    ]) {
      assert.match(shell, new RegExp(`href: "${path.replaceAll("/", "\\/")}"`));
    }
  });

  test("secondary directory excludes the focused primary destinations", () => {
    assert.match(more, /label: "Hubs"/);
    assert.match(more, /label: "Spirals"/);
    assert.match(more, /label: "Family"/);
    assert.match(more, /label: "Legacy"/);
    assert.doesNotMatch(more, /href: "\/community\/people"/);
    assert.doesNotMatch(more, /href: "\/community\/stories"/);
  });

  test("legacy short-form and circle routes normalize without dropping deep-link parameters", () => {
    assert.match(page, /if \(requestedSection === "messages"\) \{\s+setLocation\("\/messages"\)/);
    assert.equal(normalizeCommunitySection("stories"), "moments");
    assert.equal(normalizeCommunitySection("circles"), "spirals");
    assert.equal(MOMENTS_ROUTE, "/community/moments");
    assert.equal(LEGACY_MOMENTS_ROUTE, "/community/stories");
    assert.equal(SPIRALS_ROUTE, "/community/spirals");
    assert.equal(LEGACY_SPIRALS_ROUTE, "/community/circles");
    assert.match(page, /requestedSection === "stories" \|\| requestedSection === "circles"/);
    assert.match(page, /new URLSearchParams\(search\)\.toString\(\)/);
    assert.match(page, /query\.get\("sparkId"\) \?\? query\.get\("storyId"\)/);
    assert.match(moments, /openSparkId/);
  });

  test("short-form display language is Sparks inside the Moments destination", () => {
    const contract = fs.readFileSync(
      path.join(__dirname, "../../components/community/CommunityExperienceContract.ts"),
      "utf8",
    );
    assert.match(contract, /destination: "Moments"/);
    assert.match(contract, /itemSingular: "Spark"/);
    assert.match(contract, /durableNarrative: "Stories"/);
    assert.match(feed, /Create a Spark/);
    assert.match(storyVisual, /Create a Spark/);
    assert.match(storyVisual, /Publish Spark/);
    assert.match(storyVisual, /aria-label=\{ui\("Community Moments"\)\}/);
  });

  test("Moments keeps the existing immersive viewer controls and reduced-motion support", () => {
    assert.match(storyRail, /const advanceFrame = useCallback/);
    assert.match(storyRail, /const moveToAuthor = useCallback/);
    assert.match(storyRail, /window\.addEventListener\("keydown", onKeyDown\)/);
    assert.match(storyRail, /onHoldChange=\{setStoryPaused\}/);
    assert.match(storyRail, /onSwipe=\{\(direction\) =>/);
    assert.match(storyVisual, /onPointerDown=/);
    assert.match(storyVisual, /window\.addEventListener\("pointerup", up\)/);
    assert.match(storyStyles, /prefers-reduced-motion: reduce/);
  });

  test("story API remains the compatible persistence and media boundary", () => {
    assert.match(page, /storyId/);
    assert.match(fs.readFileSync(path.join(__dirname, "../../components/community/CommunityStoryRail.tsx"), "utf8"), /\/api\/community\/stories/);
    assert.match(fs.readFileSync(path.join(__dirname, "../../lib/storyMediaPipeline.ts"), "utf8"), /validateStoryMedia/);
  });

  test("shared Community posts preserve a deep link to the conversation card", () => {
    const home = fs.readFileSync(path.join(__dirname, "../../components/community/CommunityHomeView.tsx"), "utf8");
    assert.match(page, /postId/);
    assert.match(home, /openPostId/);
    assert.match(feed, /searchParams\.set\("postId"/);
    assert.match(feed, /community-post-\$\{item\.id\}/);
  });

  test("Community feed videos use viewport-aware autoplay without bypassing authenticated media", () => {
    assert.match(feed, /IntersectionObserver/);
    assert.match(feed, /prefers-reduced-motion/);
    assert.match(feed, /video\.play\(\)/);
    assert.match(feed, /video\.pause\(\)/);
    assert.match(feed, /headers: authHeaders\(\)/);
  });

  test("authenticated profile activity fetches do not create background auth failures", () => {
    assert.match(
      profile,
      /fetch\(`\$\{base\}\/api\/requests\?requester_id=\$\{userId\}&status=completed&limit=6`,\s*\{\s*headers: authHeaders\(\),\s*\}\)/,
    );
  });

  test("People searches approved users and enters the existing direct-message flow", () => {
    assert.match(people, /\/api\/messages\/direct\/users\?\$\{params\.toString\(\)\}/);
    assert.match(people, /resolvePeopleCity\(currentUser\?\.city\)/);
    assert.doesNotMatch(people, /PeopleDiscoveryView|hubId/);
    assert.match(people, /headers: authHeaders\(\)/);
    assert.match(people, /\/messages\?mode=direct&recipientId=/);
    assert.match(people, /Email addresses stay private/);
  });

  test("IP locale fallback uses a CORS-capable provider and accepts zero coordinates", () => {
    assert.match(localeUtils, /https:\/\/ipwho\.is\//);
    assert.doesNotMatch(localeUtils, /https:\/\/ipapi\.co\//);
    assert.match(localeUtils, /Number\.isFinite\(json\.latitude\)/);
    assert.match(localeUtils, /Number\.isFinite\(json\.longitude\)/);
  });

  test("Story gallery previews uploaded video files as video thumbnails", () => {
    assert.match(storyVisual, /item\.type === "video" \? \(/);
    assert.match(storyVisual, /<video src=\{item\.src\} muted playsInline preload="metadata"/);
    assert.match(storyStyles, /\.nia-story-gallery__item img, \.nia-story-gallery__item video/);
  });
});