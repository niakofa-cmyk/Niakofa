import { describe, test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { HELP_CATEGORIES } from "@workspace/trust-tiers";
import { resolveRequestCategory } from "../request-category-handoff";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sourceRoot = path.resolve(__dirname, "../../");
const requestNew = fs.readFileSync(path.join(sourceRoot, "pages/request-new.tsx"), "utf8");
const exchangeView = fs.readFileSync(path.join(sourceRoot, "components/community/CommunityExchangeView.tsx"), "utf8");
const exchangeSparks = fs.readFileSync(path.join(sourceRoot, "components/community/CommunityExchangeSparks.tsx"), "utf8");
const sparkComposer = fs.readFileSync(path.join(sourceRoot, "components/community/CommunityExchangeSparkComposer.tsx"), "utf8");
const i18n = fs.readFileSync(path.join(sourceRoot, "i18n.ts"), "utf8");

describe("Exchange category and responsive UI contracts", () => {
  test("a sensitive category handoff takes precedence over a saved local draft", () => {
    assert.equal(resolveRequestCategory("medical", "groceries"), "medical");
    assert.equal(resolveRequestCategory(null, "groceries"), "groceries");
    assert.equal(resolveRequestCategory(null, null), "other");
    assert.match(exchangeView, /navigate\(`\/request\/new\?category=\$\{postForm\.category\}`\)/);
    assert.match(requestNew, /resolveRequestCategory\(prefillCategory, vals\.category\)/);
  });

  test("all 29 shared help categories remain available and use existing Spanish labels", () => {
    assert.equal(HELP_CATEGORIES.length, 29);
    for (const category of HELP_CATEGORIES) {
      assert.ok(requestNew.includes(`value: "${category}"`), `Request help is missing ${category}`);
    }
    assert.match(requestNew, /useTranslation/);
    assert.match(requestNew, /t\(`category\.\$\{category\.value\}`/);
    assert.match(exchangeView, /i18n\.t\(`category\.\$\{category\.value\}`/);
    assert.match(i18n, /medical:\s*"Médico"/);
    assert.match(exchangeView, /requiresHelpFlow\(postForm\.category\)/);
  });

  test("emergency category or urgency shows the 911 disclaimer banner", () => {
    assert.match(requestNew, /urgency === "emergency" \|\| selectedCategory === "emergency"/);
    assert.match(requestNew, /Niakofa is not an emergency service — call 911 for emergencies\./);
  });

  test("icon-only Exchange controls meet the 44px touch-size minimum", () => {
    assert.match(exchangeView, /className="[^"]*min-h-11 min-w-11[^"]*" aria-label=\{tx\(k\("Close dialog"\)\)\} data-testid="button-close-dialog"/);
    assert.match(exchangeView, /className="[^"]*min-h-11 min-w-11[^"]*" aria-label=\{tx\(k\("Dismiss notice"\)\)\} data-testid="button-dismiss-notice"/);
  });

  test("Spark capture retains its 60-second cap and visible final countdown", () => {
    const camera = fs.readFileSync(path.join(sourceRoot, "components/community/StoryCameraRecorder.tsx"), "utf8");
    const cameraLimits = fs.readFileSync(path.join(sourceRoot, "components/community/story-camera-utils.ts"), "utf8");
    assert.match(cameraLimits, /STORY_CAMERA_CLIP_MAX_MS\s*=\s*60_000/);
    assert.match(camera, /singleVideo \? CLIP_MAX_MS/);
    assert.match(camera, /data-testid="status-spark-clip-countdown"/);
    assert.match(exchangeSparks, /60 seconds/);
    assert.match(sparkComposer, /60 seconds/);
  });

  test("Exchange keeps responsive scroll and loading/error/empty states without public rankings", () => {
    assert.match(exchangeView, /overflow-x-auto/);
    assert.match(exchangeView, /max-h-\[calc\(100dvh-2rem\)\] overflow-y-auto/);
    assert.match(exchangeView, /data-testid="loading-listings"/);
    assert.match(exchangeView, /data-testid="error-listings"/);
    assert.match(exchangeView, /data-testid="empty-listings"/);
    assert.doesNotMatch(`${exchangeView}\n${exchangeSparks}\n${sparkComposer}`, /leaderboard|gratitude|badges|trust bonus|rewards?/i);
  });
});
