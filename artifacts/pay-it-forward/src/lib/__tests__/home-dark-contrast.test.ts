import { describe, test } from "node:test";
import * as assert from "node:assert";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const river = fs.readFileSync(
  path.join(__dirname, "../../components/community/river-community-slice.css"),
  "utf8",
);

// Palette (index.css): the only colors this slice may use.
const NAVY = "#0A1C2E";
const MIST = "#7EBFD9";
const CREAM = "#F8F3E9";
const DEEP = "#083D4C";
const CYAN = "#14A8BC";

function luminance(hex: string): number {
  const channels = hex.slice(1).match(/../g)!.map((c) => parseInt(c, 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
function darkRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = river.match(new RegExp(`html\\.dark \\.nk-river-home ${escaped} \\{([^}]*)\\}`));
  assert.ok(match, `missing dark rule for ${selector}`);
  return match[1]!;
}

describe("Home dark-mode contrast (blocking board-check fix)", () => {
  test("hero copy switches to light tokens on the navy shell", () => {
    assert.match(darkRule(".gv-home-panel__title"), /color: var\(--river-cream\)/);
    assert.match(darkRule(".gv-home-panel__eyebrow"), /color: var\(--river-mist\)/);
    assert.match(darkRule(".gv-home-panel__accent"), /color: var\(--river-mist\)/);
    assert.match(darkRule(".gv-home-panel__lede"), /color: var\(--river-mist\)/);
    assert.match(darkRule(".gv-home-panel__mission"), /color: var\(--river-cream\)/);
    assert.ok(contrast(CREAM, NAVY) >= 7, "cream on navy must pass AA");
    assert.ok(contrast(MIST, NAVY) >= 4.5, "mist on navy must pass AA");
  });

  test("pool card flips to Deep Flow so the Reserve figure is readable", () => {
    assert.match(darkRule(".gv-pool-card"), /var\(--river-deep\)/);
    assert.match(darkRule(".gv-pool-card__coverage-label strong"), /color: var\(--river-cream\)/);
    assert.match(darkRule(".gv-pool-card__balance strong"), /color: var\(--river-cream\)/);
    assert.match(darkRule(".gv-pool-card__coverage-label"), /color: var\(--river-mist\)/);
    assert.match(darkRule(".gv-pool-card__progress span"), /background: var\(--river-cyan\)/);
    assert.ok(contrast(CREAM, DEEP) >= 7, "cream on deep must pass AA");
    assert.ok(contrast(MIST, DEEP) >= 4.5, "mist on deep must pass AA");
    assert.ok(contrast(CYAN, DEEP) >= 3, "cyan progress on deep must be visible");
  });

  test("open-requests heading and empty state switch to light tokens", () => {
    assert.match(darkRule(".gv-open-requests__heading h2"), /color: var\(--river-cream\)/);
    assert.match(darkRule(".nia-home__empty h2"), /color: var\(--river-cream\)/);
    assert.match(darkRule(".nia-home__empty"), /color: var\(--river-mist\)/);
  });

  test("no dark home rule reintroduces navy/deep text on the shell", () => {
    const darkHome = [...river.matchAll(/html\.dark \.nk-river-home [^{]+\{([^}]*)\}/g)]
      .map((m) => m[1]!).join("\n");
    assert.ok(darkHome.length > 0);
    assert.doesNotMatch(darkHome, /color: var\(--river-navy\)/);
    assert.doesNotMatch(darkHome, /color: var\(--river-deep\)/);
  });
});
