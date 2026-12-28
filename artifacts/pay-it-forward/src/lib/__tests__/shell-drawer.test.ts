import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseOpaqueId, withOverlayParam, withoutOverlayParam } from "../url-drawer.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("opaque id parsing rejects junk", () => {
  assert.equal(parseOpaqueId("42"), 42);
  for (const bad of [null, "", "0", "-1", "1.5", "abc", "1e3", " 1"]) assert.equal(parseOpaqueId(bad), null);
});
test("overlay param preserves others, close removes one layer", () => {
  assert.equal(withOverlayParam("?tab=browse&sheet=comments", "need", 7), "?tab=browse&sheet=comments&need=7");
  assert.equal(withoutOverlayParam("?tab=browse&need=7&sheet=comments", "need"), "?tab=browse&sheet=comments");
  assert.equal(withoutOverlayParam("?need=7", "need"), "");
});
test("shell contract: dvh, safe-area, overscroll, 5 tabs, lazy deferred", () => {
  const css = read("../../index.css");
  assert.match(css, /min-height: 100dvh/);
  assert.match(css, /overscroll-behavior-y: contain/);
  assert.match(css, /env\(safe-area-inset-bottom/);
  const nav = read("../../components/BottomNav.tsx");
  for (const p of ["/community", "/community/moments", "/community/people", "/community/exchange", "/profile"])
    assert.ok(nav.includes(`path: "${p}"`), p);
  assert.match(nav, /fixed bottom-0/);
  const app = read("../../App.tsx");
  assert.match(app, /lazy\(\(\) => import\("@\/pages\/family-vault"\)\)/);
  assert.match(app, /DeferredFeaturePage/);
});
test("drawer pilot: focus trap, Escape, server-authorized fetch, no exact address shown", () => {
  const drawer = read("../../components/UrlDrawer.tsx");
  assert.match(drawer, /aria-modal="true"/);
  assert.match(drawer, /Escape/);
  assert.match(drawer, /returnFocusRef/);
  assert.match(drawer, /useReducedMotion/);
  const page = read("../../pages/civic-needs.tsx");
  assert.match(page, /\/api\/civic\/needs\/\$\{highlightNeedId\}/);
  assert.match(page, /UrlDrawer/);
  assert.doesNotMatch(page, /detailNeed\.(lat|lng|address)/);
});
test("PWA manifest standalone + icons; SW never caches navigation/API", () => {
  const manifest = JSON.parse(read("../../../public/manifest.json"));
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.icons.some((i: { sizes: string }) => i.sizes === "192x192"));
  assert.ok(manifest.icons.some((i: { purpose: string }) => i.purpose === "maskable"));
  const sw = read("../../../public/sw.js");
  assert.match(sw, /pathname\.startsWith\("\/api\/"\)/);
  assert.match(sw, /Navigation HTML is never cached/);
  assert.match(sw, /"\/icon-maskable-512\.png"/);
  const navBlock = sw.slice(sw.indexOf('request.mode === "navigate"'), sw.indexOf("// Static assets"));
  assert.doesNotMatch(navBlock, /cache\.put/);
});
test("small bird mark is wired to favicon, PWA, and raster app icons", () => {
  const smallMark = read("../../../public/favicon.svg");
  const html = read("../../../index.html");
  const manifest = JSON.parse(read("../../../public/manifest.json"));
  const sw = read("../../../public/sw.js");
  const detailedMark = read("../../components/community/NiakofaRiverMark.tsx");
  assert.equal(manifest.background_color, "#F7F1E3");
  assert.equal(manifest.theme_color, "#0A4A5A");
  assert.match(smallMark, /viewBox="0 0 512 512"/);
  assert.equal((smallMark.match(/<path\b/g) ?? []).length, 2);
  assert.match(smallMark, /fill="#0A4A5A"/);
  assert.match(smallMark, /fill="#F7F1E3"/);
  assert.match(smallMark, /stroke="#9FD6EE"/);
  assert.match(html, /rel="icon" type="image\/svg\+xml" href="\/favicon\.svg"/);
  assert.match(html, /name="theme-color" content="#0A4A5A"/);
  assert.ok(manifest.icons.some((icon: { src: string }) => icon.src === "/favicon.svg"));
  assert.match(sw, /"\/favicon\.svg"/);
  assert.match(sw, /niakofa-v8/);
  assert.equal((detailedMark.match(/<path\b/g) ?? []).length, 3);
  for (const [filename, size] of [
    ["favicon-16.png", 16],
    ["favicon-32.png", 32],
    ["apple-touch-icon.png", 180],
    ["icon-192.png", 192],
    ["icon-512.png", 512],
    ["icon-maskable-512.png", 512],
  ] as const) {
    const png = readFileSync(new URL(`../../../public/${filename}`, import.meta.url));
    assert.equal(png.readUInt32BE(16), size, `${filename} width`);
    assert.equal(png.readUInt32BE(20), size, `${filename} height`);
  }
});
test("Mapbox reuses map instance across remounts", () => {
  assert.match(read("../../pages/map.tsx"), /reuseMaps/);
});
