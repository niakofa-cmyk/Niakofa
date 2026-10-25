import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = (relativePath: string) =>
  fs.readFileSync(path.join(__dirname, relativePath), "utf8");

describe("Niakofa Kids discovery links", () => {
  test("Kids is present in the shared desktop and mobile navigation", () => {
    const sharedNav = source("../appNavItems.ts");

    assert.match(sharedNav, /key: "kids", label: "Niakofa Kids", icon: Baby, href: "\/kids\/", testId: "link-niakofa-kids"/);
    assert.match(sharedNav, /isActive: \(l\) => l\.startsWith\("\/kids"\)/);
  });

  test("Kids is reachable from the mobile map menu and both Community directories", () => {
    const mapNav = source("../../components/BottomNav.tsx");
    const communityMenu = source("../../components/community/CommunitySocialShell.tsx");
    const communityDirectory = source("../../components/community/CommunityMoreDirectory.tsx");

    assert.match(mapNav, /href="\/kids\/"/);
    assert.match(mapNav, /aria-label="Open Niakofa Kids"/);
    assert.match(mapNav, /data-testid="link-niakofa-kids-map-menu"/);
    assert.match(communityMenu, /href: "\/kids\/", label: "Niakofa Kids", description: "Stories, imagination, and family-friendly projects", icon: Baby/);
    assert.match(communityDirectory, /href: "\/kids\/", label: "Niakofa Kids", description: "Stories, imagination, and family-friendly projects", icon: Baby/);
  });

  test("visitors can find Kids from login and the Kids routes render before authentication", () => {
    const login = source("../../pages/login.tsx");
    const app = source("../../App.tsx");

    assert.match(login, /href="\/kids\/"[\s\S]*data-testid="link-niakofa-kids-login"[\s\S]*Explore Niakofa Kids/);
    assert.match(app, /if \(isKidsHome\) return <KidsHomePage \/>;/);
    assert.match(app, /if \(isWarForMars\) return <WarForMarsLandingPage \/>;/);
  });

  test("the game catalog links Play Now to the verified WFM root and keeps Learn More separate", () => {
    const kidsPage = source("../../pages/kids.tsx");
    const launchConfig = source("../../config/kids-content.ts");

    assert.match(kidsPage, /id="kids-games"[^>]*data-testid="section-kids-game-catalog"/);
    assert.match(kidsPage, /data-testid="link-kids-feature-war-for-mars">Learn More/);
    assert.match(kidsPage, /data-testid="link-wfm-play-now"/);
    assert.match(launchConfig, /href: "https:\/\/workspacewar-for-mars-production\.up\.railway\.app\/"/);
    assert.match(launchConfig, /verifiedPubliclyReachable: true/);
    assert.match(kidsPage, /PUBLIC WEB ENTRY · SIGN-IN REQUIRED/);
    assert.match(kidsPage, /sign in through the existing Clerk app to enter the game UI/);
    assert.match(kidsPage, /href=\{wfmLaunch\.href\}/);
    assert.match(kidsPage, /href="\/kids\/wfm" data-testid="link-kids-feature-war-for-mars">Learn More/);
    assert.doesNotMatch(kidsPage, /NO VERIFIED PUBLIC PLAY ROUTE/);
    assert.doesNotMatch(kidsPage, /link-nasa-space-games|link-nasa-dsn-game|dsn-game/);
    assert.doesNotMatch(kidsPage, /href="https:\/\/spaceplace\.nasa\.gov\/menu\/play\//);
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

  test("War for Mars information stays separate and explains the public entry and sign-in requirement", () => {
    const kidsPage = source("../../pages/kids.tsx");
    const marsPage = kidsPage.slice(kidsPage.indexOf("export function WarForMarsLandingPage"));

    assert.match(kidsPage, /resolveWarForMarsLaunch/);
    assert.match(kidsPage, /Public web entry available/);
    assert.match(kidsPage, /sign in through the existing Clerk app to enter the game UI/);
    assert.match(kidsPage, /data-testid="link-kids-feature-war-for-mars">Learn More/);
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
