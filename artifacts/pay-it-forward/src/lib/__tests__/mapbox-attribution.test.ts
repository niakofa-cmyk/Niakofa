import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.join(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(srcRoot, rel), "utf8");

// Every react-map-gl <Map> in the app. Mapbox terms require attribution and
// the Mapbox logo to stay visible. react-map-gl's Map prop only accepts a
// boolean, so the compliant pattern is attributionControl={false} (default
// control off) PLUS an explicit compact <AttributionControl> child — the
// control must never simply be absent, and CSS must never hide the logo.
const MAP_FILES = [
  "pages/map.tsx",
  "pages/globe.tsx",
  "pages/request-active.tsx",
  "pages/request-new.tsx",
  "pages/request-track.tsx",
  "components/diaspora/DiasporaGlobeFirst.tsx",
  "components/messages/RequestLiveMapCard.tsx",
];

describe("Mapbox attribution stays visible (terms compliance)", () => {
  for (const rel of MAP_FILES) {
    test(`${rel} renders an explicit compact AttributionControl`, () => {
      const source = read(rel);
      assert.match(source, /<AttributionControl compact position="bottom-right" \/>/);
      assert.match(source, /AttributionControl,|AttributionControl \}/);
    });
  }

  test("global CSS never hides the Mapbox logo or attribution control", () => {
    const css = read("index.css");
    assert.doesNotMatch(css, /\.mapboxgl-ctrl-logo\s*\{[^}]*display:\s*none/);
    assert.doesNotMatch(css, /\.mapboxgl-ctrl-attrib\s*\{[^}]*display:\s*none/);
    assert.doesNotMatch(css, /\.mapboxgl-ctrl-bottom-left\s*\{[^}]*display:\s*none/);
  });
});
