import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveWarForMarsLaunch } from "../../config/kids-content";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = (relativePath: string) =>
  fs.readFileSync(path.join(__dirname, relativePath), "utf8");

describe("Niakofa Kids discovery links", () => {
  test("Kids nav entry is deferred behind the launch flag in shared navigation", () => {
    const sharedNav = source("../appNavItems.ts");

    assert.match(sharedNav, /key: "kids", label: "Niakofa Kids", icon: Baby, href: "\/kids\/", testId: "link-niakofa-kids"/);
    assert.match(sharedNav, /isLaunchFeatureEnabled\("kids"\)/);
    assert.match(sharedNav, /isActive: \(l: string\) => l\.startsWith\("\/kids"\)/);
  });

  test("Kids map-menu and Community directory entries are flag-gated while deferred", () => {
    const mapNav = source("../../components/BottomNav.tsx");
    const communityMenu = source("../../components/community/CommunitySocialShell.tsx");
    const communityDirectory = source("../../components/community/CommunityMoreDirectory.tsx");

    assert.match(mapNav, /isLaunchFeatureEnabled\("kids"\)/);
    assert.match(mapNav, /href="\/kids\/"/);
    assert.match(mapNav, /aria-label="Open Niakofa Kids"/);
    assert.match(mapNav, /data-testid="link-niakofa-kids-map-menu"/);
    assert.match(communityMenu, /isLaunchFeatureEnabled\("kids"\)/);
    assert.match(communityMenu, /href: "\/kids\/", label: "Niakofa Kids", description: "Stories, imagination, and family-friendly projects", icon: Baby/);
    assert.match(communityDirectory, /isLaunchFeatureEnabled\("kids"\)/);
    assert.match(communityDirectory, /href: "\/kids\/", label: "Niakofa Kids", description: "Stories, imagination, and family-friendly projects", icon: Baby/);
  });

  test("login Kids link is flag-gated while deferred and Kids routes still render", () => {
    const login = source("../../pages/login.tsx");
    const app = source("../../App.tsx");

    assert.match(login, /isLaunchFeatureEnabled\("kids"\)/);
    assert.match(login, /href="\/kids\/"[\s\S]*data-testid="link-niakofa-kids-login"[\s\S]*Explore Niakofa Kids/);
    assert.match(app, /if \(isKidsHome\) return isLaunchFeatureEnabled\("kids"\) \? <KidsHomePage \/> : <DeferredKidsPage \/>;/);
    assert.match(app, /if \(isWarForMarsAbout\) return <WarForMarsLandingPage \/>;/);
    assert.match(app, /pathname === "\/kids\/wfm\/about"/);
  });

  test("the game catalog enables the production game and keeps information at /about", () => {
    const kidsPage = source("../../pages/kids.tsx");
    const launchConfig = source("../../config/kids-content.ts");

    assert.match(kidsPage, /id="kids-games"[^>]*data-testid="section-kids-game-catalog"/);
    assert.match(kidsPage, /data-testid="link-kids-feature-war-for-mars">Learn More/);
    assert.match(kidsPage, /data-testid="link-wfm-play-now"/);
    assert.match(launchConfig, /href: "\/kids\/wfm"/);
    assert.match(launchConfig, /verifiedPubliclyReachable: true/);
    assert.match(kidsPage, /WEB GAME · SIGN-IN REQUIRED/);
    assert.match(kidsPage, /Play link awaiting verification/);
    assert.match(kidsPage, /href=\{wfmLaunch\.href\}/);
    assert.match(kidsPage, /href="\/kids\/wfm\/about" data-testid="link-kids-feature-war-for-mars">Learn More/);
    assert.match(kidsPage, /href="\/kids\/wfm\/about" data-testid="link-footer-war-for-mars"/);
    assert.doesNotMatch(kidsPage, /NO VERIFIED PUBLIC PLAY ROUTE/);
    assert.doesNotMatch(kidsPage, /link-nasa-space-games|link-nasa-dsn-game|dsn-game/);
    assert.doesNotMatch(kidsPage, /href="https:\/\/spaceplace\.nasa\.gov\/menu\/play\//);
  });

  test("launch availability does not depend on staging certification but retains URL safeguards", () => {
    assert.deepStrictEqual(resolveWarForMarsLaunch(), {
      status: "available", href: "/kids/wfm", external: false,
    });
    assert.deepStrictEqual(resolveWarForMarsLaunch({ href: null, verifiedPubliclyReachable: true }), { status: "coming-soon" });
    assert.deepStrictEqual(resolveWarForMarsLaunch({ href: "/kids/wfm", verifiedPubliclyReachable: false }), { status: "unverified" });
    for (const href of ["javascript:alert(1)", "//example.com/game", "http://example.com", "https://user:pass@example.com"]) {
      assert.deepStrictEqual(resolveWarForMarsLaunch({ href, verifiedPubliclyReachable: true }), { status: "invalid" });
    }
  });

  test("the Replit preview forwards game routes and WebSockets without taking over the about page", () => {
    const viteConfig = source("../../../vite.config.ts");
    const apiArtifact = source("../../../../api-server/.replit-artifact/artifact.toml");

    assert.match(viteConfig, /"\^\/kids\/wfm\(\?:\/\(\?!about/);
    assert.match(viteConfig, /target: apiProxyTarget,[\s\S]*?ws: true/);
    assert.match(apiArtifact, /paths = \["\/api", "\/ws", "\/kids\/wfm\/ws"\]/);
  });

  test("Watch & Explore uses a curated external video page without embedded autoplay", () => {
    const kidsPage = source("../../pages/kids.tsx");

    assert.ok(kidsPage.includes('href="https://spaceplace.nasa.gov/menu/videos/" target="_blank" rel="noopener noreferrer" data-testid="link-nasa-videos"'));
    assert.match(kidsPage, /NASA Space Place opens in a new tab and is outside Niakofa/);
    assert.match(kidsPage, /Videos are not embedded here and will not autoplay/);
    assert.doesNotMatch(kidsPage, /<(?:video|iframe)[^>]*autoplay/i);
  });

  test("Learn & Create contains sourced Mars facts, drawing prompts, STEM activity, and load/error states", () => {
    const learnCreate = source("../../pages/KidsLearnCreateSection.tsx");
    const kidsPage = source("../../pages/kids.tsx");

    assert.ok(learnCreate.includes('href="https://spaceplace.nasa.gov/all-about-mars/en/"'));
    assert.match(learnCreate, /fourth planet from the Sun/);
    assert.match(learnCreate, /Phobos and Deimos/);
    assert.match(learnCreate, /button-kids-new-spaceship-prompt/);
    assert.match(learnCreate, /button-kids-rover-route-hint/);
    assert.match(kidsPage, /status-kids-content-loading/);
    assert.match(kidsPage, /status-kids-content-error/);
    assert.match(kidsPage, /button-kids-content-retry/);
  });

  test("War for Mars information stays separate and avoids claiming unverified availability", () => {
    const kidsPage = source("../../pages/kids.tsx");
    const marsPage = kidsPage.slice(kidsPage.indexOf("export function WarForMarsLandingPage"));

    assert.match(kidsPage, /resolveWarForMarsLaunch/);
    assert.match(kidsPage, /Web game available on Niakofa/);
    assert.match(kidsPage, /link-mars-play-now/);
    assert.match(kidsPage, /launch link is not a claim that every feature is certified/);
    assert.match(kidsPage, /No age rating has been published/);
    assert.match(kidsPage, /data-testid="link-kids-feature-war-for-mars">Learn More/);
    assert.match(kidsPage, /\/kids\/wfm\/about/);
    assert.doesNotMatch(marsPage, /href="https?:\/\//i);
    assert.doesNotMatch(marsPage, /No verified public release|There is no confirmed public version available/);
  });

  test("the local Kids challenge supports answering, advancing, completing, and resetting without saving personal data", () => {
    const kidsPage = source("../../pages/kids.tsx");
    const challenge = kidsPage.slice(0, kidsPage.indexOf("export function WarForMarsLandingPage"));

    assert.match(challenge, /data-testid="section-kids-challenge"/);
    assert.match(challenge, /button-kids-challenge-answer-\$\{index \+ 1\}/);
    assert.match(challenge, /data-testid="button-kids-challenge-next"/);
    assert.match(challenge, /data-testid="status-kids-challenge-complete"/);
    assert.match(challenge, /data-testid="button-kids-challenge-reset"/);
    assert.match(challenge, /Stays right here · no information collected/);
    assert.doesNotMatch(challenge, /localStorage|sessionStorage|fetch\(/);
  });
});
