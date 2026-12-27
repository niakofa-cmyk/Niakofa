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
    assert.match(bottomNav, /isLaunchFeatureEnabled\("diaspora"\)/);
    assert.match(bottomNav, /isLaunchFeatureEnabled\("kids"\)/);

    for (const menu of [
      "../../components/community/CommunitySocialShell.tsx",
      "../../components/community/CommunityMoreDirectory.tsx",
    ]) {
      const text = source(menu);
      assert.match(text, /isLaunchFeatureEnabled\("diaspora"\)/);
      assert.match(text, /isLaunchFeatureEnabled\("familyLegacy"\)/);
      assert.match(text, /isLaunchFeatureEnabled\("kids"\)/);
    }

    assert.match(source("../../pages/login.tsx"), /isLaunchFeatureEnabled\("kids"\)/);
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
});
