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
});
