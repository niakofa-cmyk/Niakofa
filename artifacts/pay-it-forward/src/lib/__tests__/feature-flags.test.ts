import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { LAUNCH_FEATURES, isLaunchFeatureEnabled } from "../feature-flags";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = (relativePath: string) =>
  fs.readFileSync(path.join(__dirname, relativePath), "utf8");

describe("launch deferral flags", () => {
  test("Kids, Diaspora/Hubs, Family Legacy, and Nia are deferred (off) for launch", () => {
    assert.deepStrictEqual({ ...LAUNCH_FEATURES }, {
      kids: false,
      diaspora: false,
      familyLegacy: false,
      nia: false,
      rewards: false,
      nkV5Shell: false,
      mediaTrim: false,
    });
    assert.strictEqual(isLaunchFeatureEnabled("kids"), false);
    assert.strictEqual(isLaunchFeatureEnabled("diaspora"), false);
    assert.strictEqual(isLaunchFeatureEnabled("familyLegacy"), false);
    assert.strictEqual(isLaunchFeatureEnabled("nia"), false);
  });

  test("every nav surface gates its deferred entries behind the flags", () => {
    const sharedNav = source("../appNavItems.ts");
    assert.match(sharedNav, /isLaunchFeatureEnabled\("kids"\)/);
    assert.match(sharedNav, /isLaunchFeatureEnabled\("diaspora"\)/);
    assert.match(sharedNav, /isLaunchFeatureEnabled\("nia"\)/);

    const bottomNav = source("../../components/BottomNav.tsx");
    assert.match(bottomNav, /isLaunchFeatureEnabled\("kids"\)/);

    // §11 item 2.7: both Community "more" surfaces render the one
    // shared list, so the flag gating lives in communityMoreItems.ts.
    for (const menu of [
      "../../components/community/communityMoreItems.ts",
    ]) {
      const text = source(menu);
      assert.match(text, /isLaunchFeatureEnabled\("diaspora"\)/);
      assert.match(text, /isLaunchFeatureEnabled\("familyLegacy"\)/);
      assert.match(text, /isLaunchFeatureEnabled\("kids"\)/);
    }

    assert.match(source("../../pages/login.tsx"), /isLaunchFeatureEnabled\("kids"\)/);
  });

  test("base bottom navigation stays at five tabs regardless of the Diaspora flag", () => {
    const bottomNav = source("../../components/BottomNav.tsx");
    const baseTabs = bottomNav.match(/const BASE_TABS: Tab\[\] = \[([\s\S]*?)\n\];/);
    assert.ok(baseTabs, "BASE_TABS must remain an explicit, testable list");

    const paths = [...baseTabs[1].matchAll(/path:\s*"([^"]+)"/g)].map((match) => match[1]);
    assert.deepStrictEqual(paths, [
      "/community",
      "/community/moments",
      "/community/people",
      "/community/exchange",
      "/profile",
    ]);
    // The base list has no feature-flag dependency, so Diaspora on/off cannot
    // add or remove a tab. Other deferred controls (such as Kids) stay gated.
    assert.doesNotMatch(baseTabs[1], /diaspora|isLaunchFeatureEnabled/);
    assert.doesNotMatch(bottomNav, /isLaunchFeatureEnabled\("diaspora"\)/);
    assert.match(bottomNav, /isLaunchFeatureEnabled\("kids"\)/);
  });

  test("Community home/discovery and dashboard gate Diaspora CTAs behind the flag", () => {
    for (const surface of [
      "../../components/community/CommunityHomeView.tsx",
      "../../components/community/CommunityDiscoveryViews.tsx",
      "../../pages/dashboard.tsx",
    ]) {
      assert.match(source(surface), /isLaunchFeatureEnabled\("diaspora"\)/);
    }
    // No-Hub empty state must not dead-end while Diaspora is deferred.
    assert.match(
      source("../../components/community/CommunityHomeView.tsx"),
      /href="\/community\?tab=exchange"/,
    );
  });

  test("direct links to deferred routes land on the deferred page", () => {
    const app = source("../../App.tsx");
    // Kids public routes (incl. War for Mars about) are flag-gated.
    assert.match(app, /isLaunchFeatureEnabled\("kids"\) \? <KidsHomePage \/> : <DeferredKidsPage \/>/);
    assert.match(app, /isLaunchFeatureEnabled\("kids"\) \? <WarForMarsLandingPage \/> : <DeferredKidsPage \/>/);
    // Diaspora/Hubs and Family Legacy routes are flag-gated, paths preserved.
    for (const route of ["/hub-leader/:id", "/diaspora", "/diaspora/dna", "/diaspora/heritage", "/diaspora/research", "/diaspora/preserve"]) {
      assert.ok(app.includes(`path="${route}" component={isLaunchFeatureEnabled("diaspora")`), route);
    }
    for (const route of ["/family/:id", "/diaspora/family", "/diaspora/tree", "/diaspora/timeline"]) {
      assert.ok(app.includes(`path="${route}" component={isLaunchFeatureEnabled("familyLegacy")`), route);
    }
    // Core Messages doorway stays live.
    assert.match(app, /path="\/diaspora\/messages" component=\{MessagesPage\}/);

    const page = source("../../pages/deferred-feature.tsx");
    assert.match(page, /noindex, nofollow/);
    assert.match(page, /Coming later/);
    assert.doesNotMatch(page, /<form|Play Now|type="file"/);
  });

  test("hub feed stays readable on Community home but its write controls hide while Diaspora is deferred", () => {
    const panel = source("../../components/community/HubCommunityFeedPanel.tsx");
    assert.match(panel, /const hubWritesEnabled = isLaunchFeatureEnabled\("diaspora"\)/);
    assert.match(panel, /hubWritesEnabled && feed\?\.permissions\.can_post/);
    assert.match(panel, /hubWritesEnabled && feed\.permissions\.can_comment/);
  });

  test("Ask Nia surfaces hide while Nia is deferred", () => {
    for (const surface of [
      "../../components/messages/MessengerMobileHome.tsx",
      "../../components/messages/ConversationList.tsx",
      "../../pages/pending-approval.tsx",
    ]) {
      assert.match(source(surface), /isLaunchFeatureEnabled\("nia"\)/, surface);
    }
    // Mobile search must not promise Nia while the flag is off.
    assert.match(
      source("../../components/messages/MessengerMobileHome.tsx"),
      /isLaunchFeatureEnabled\("nia"\) \? tx\(k\("Ask Nia or search"\)\) : tx\(k\("Search messages"\)\)/,
    );
  });

  test("helper profile hides public counts and trust-score copy while rewards are deferred", () => {
    const profile = source("../../pages/helper-profile.tsx");
    assert.match(
      profile,
      /\{isLaunchFeatureEnabled\("rewards"\) && \(\s*<div className="grid gap-3 grid-cols-2"/,
    );
    assert.match(
      profile,
      /isLaunchFeatureEnabled\("rewards"\) && \(\s*<div className=\{`rounded-2xl[\s\S]*?Reliability/,
    );
    // The trust-score explanation only renders with the scores themselves;
    // factual Verification status carries the pilot.
    assert.match(
      profile,
      /\{isLaunchFeatureEnabled\("rewards"\) && \(\s*<div className="bg-muted\/30/,
    );
  });

  test("Spirals community stats card is retired with the rewards machinery", () => {
    const circles = source("../../pages/audio-circles.tsx");
    // §11 item (2.9)(vi): the never-populated card and its state were
    // deleted outright (owner decision 2027-01-01 — rewards are out),
    // so there is no rewards-flagged stats surface left to keep hidden.
    assert.doesNotMatch(circles, /communityStats/);
  });

  test("map helper marker and dispatch card hide trust score while rewards are deferred", () => {
    const marker = source("../../components/HelperMarker.tsx");
    assert.match(marker, /isLaunchFeatureEnabled\("rewards"\) && helper\.trust_score != null/);
    assert.doesNotMatch(marker, /\{helper\.trust_score\}% trust · \{helper\.help_count/);
    const dispatch = source("../../components/DispatchIntelligenceCard.tsx");
    assert.match(dispatch, /isLaunchFeatureEnabled\("rewards"\) && helper\.trust_score != null/);
  });

  test("core Messages hides Hub surfaces while Diaspora is deferred", () => {
    for (const surface of [
      "../../components/messages/MessageTypeTabs.tsx",
      "../../components/messages/NewMessageDialog.tsx",
      "../../components/messages/NewMessageRail.tsx",
      "../../pages/messages.tsx",
    ]) {
      assert.match(source(surface), /isLaunchFeatureEnabled\("diaspora"\)/, surface);
    }
  });
});
