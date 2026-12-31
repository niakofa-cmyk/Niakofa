import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.join(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(srcRoot, rel), "utf8");

// Map build step 3 (declutter cuts, adopted 2026-12-30, shipped 2026-12-31):
//   • live-stats pill removed from the main map
//   • floating legend card deleted; search radius moved into the settings drawer
//   • map screen exempt from the pattern band (full viewport height)
//   • right stack reduced to compass (only while rotated) + recenter
//   • settled local map rests at flat 0° pitch; globe entry/fly-in untouched
describe("Map declutter (build step 3) stays in place", () => {
  const map = read("pages/map.tsx");
  const panel = read("components/MapControlsPanel.tsx");

  test("live-stats pill is gone from the map screen", () => {
    assert.doesNotMatch(map, /StatCompact|StatRow|statsExpanded/);
    assert.doesNotMatch(map, /aria-label=\{tx\(k\("Live stats"\)\)\}/);
    // The screen-reader live summary is the counts surface that remains.
    assert.match(map, /aria-live="polite"/);
  });

  test("settled local map starts flat; globe page untouched", () => {
    assert.match(map, /pitch: 0,/);
    assert.doesNotMatch(map, /pitch: 45/);
    const globe = read("pages/globe.tsx");
    assert.match(globe, /projection="globe"/);
  });

  test("floating legend card is deleted; radius lives in the settings drawer", () => {
    assert.doesNotMatch(map, /Map legend and search radius/);
    assert.match(panel, /Search radius/);
    assert.match(panel, /onRadiusChange/);
    assert.match(map, /onRadiusChange=\{setRadiusOverride\}/);
  });

  test("map screen is exempt from the pattern band and fills the viewport", () => {
    assert.match(map, /nk-map-screen/);
    assert.match(map, /h-\[100dvh\]/);
    assert.doesNotMatch(map, /h-\[calc\(100dvh-var\(--nk-pattern-frame-height\)\)\]/);
    const css = read("components/community/river-community-slice.css");
    assert.match(css, /#root:has\(\.nk-map-screen\) \.nk-river-pattern-band--app-top \{ display: none; \}/);
  });

  test("right stack is compass (conditional on rotation) + recenter only", () => {
    assert.match(panel, /mapBearing/);
    assert.match(panel, /aria-label="Reset north"/);
    assert.match(panel, /aria-label="Recenter on my location"/);
    // Zoom pill and the icon-only orientation toggle left the stack;
    // orientation survives inside the settings drawer.
    assert.doesNotMatch(panel, /onZoomIn|onZoomOut/);
    assert.doesNotMatch(panel, /iconOnly/);
    assert.match(panel, /<OrientationToggle mode=\{orientMode\} onToggle=\{onToggleOrientation\} \/>/);
    assert.doesNotMatch(map, /handleZoomIn|handleZoomOut/);
  });
});
