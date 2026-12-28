import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const source = (relativePath: string) =>
  fs.readFileSync(path.join(__dirname, relativePath), "utf8");

describe("rewards components self-gate while rewards are deferred", () => {
  test("LiveLeaderboard renders nothing and never fetches leaderboard data", () => {
    const leaderboard = source("../../components/LiveLeaderboard.tsx");
    assert.match(leaderboard, /if \(!isLaunchFeatureEnabled\("rewards"\)\) return null;/);
    // Both HTTP fetches and the websocket handler are guarded, so wiring
    // the component back in cannot leak names/trust scores pre-launch.
    assert.strictEqual(
      leaderboard.match(/if \(!isLaunchFeatureEnabled\("rewards"\)\) return;/g)?.length,
      2,
    );
    assert.match(
      leaderboard,
      /!isLaunchFeatureEnabled\("rewards"\) \|\| event\.type !== "leaderboard_update"/,
    );
  });

  test("KindnessImpactRing hides its trust score / tier ring", () => {
    const ring = source("../../components/KindnessImpactRing.tsx");
    assert.match(ring, /if \(!isLaunchFeatureEnabled\("rewards"\)\) return null;/);
  });

  test("request completion hides goodwill points when rewards are deferred", () => {
    const activeRequest = source("../../pages/request-active.tsx");
    assert.match(
      activeRequest,
      /request\.payment_type === "goodwill" && isLaunchFeatureEnabled\("rewards"\)\s*\?\s*"\+1 goodwill point earned"/,
    );
    assert.match(
      activeRequest,
      /isLaunchFeatureEnabled\("rewards"\)\s*\?\s*" — \+1 community goodwill point" : ""/,
    );
  });

  test("public helper metrics hide completion counts while rewards are deferred", () => {
    const profile = source("../../pages/helper-profile.tsx");
    assert.match(
      profile,
      /\{isLaunchFeatureEnabled\("rewards"\) && \(\s*<div className="grid gap-3/,
    );

    const marker = source("../../components/HelperMarker.tsx");
    assert.match(
      marker,
      /isLaunchFeatureEnabled\("rewards"\) && \(helper\.trust_score != null \|\| helper\.help_count != null\)/,
    );

    const admin = source("../../pages/admin.tsx");
    assert.match(
      admin,
      /\{isLaunchFeatureEnabled\("rewards"\) && <LeaderboardRecalculateCard \/>}/,
    );
  });
});
