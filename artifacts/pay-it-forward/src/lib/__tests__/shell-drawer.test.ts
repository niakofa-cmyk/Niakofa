import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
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
test("exact Sankofa bird asset drives favicon and PWA raster icons", () => {
  const html = read("../../../index.html");
  const manifest = JSON.parse(read("../../../public/manifest.json"));
  const sw = read("../../../public/sw.js");
  const deploymentVerifier = read("../../../../../scripts/src/verify-platform-deployment.mjs");
  const birdAsset = readFileSync(new URL("../../../public/sankofa-bird-new.png", import.meta.url));
  const publicDir = new URL("../../../public/", import.meta.url);
  assert.equal(manifest.background_color, "#F7F1E3");
  assert.equal(manifest.theme_color, "#0A4A5A");
  assert.equal(
    createHash("sha256").update(birdAsset).digest("hex"),
    "2c3fec54d1ee4139d16a9f5802647a730f94dd7dfa6e1a5c052f044f623ab046",
  );
  assert.equal(birdAsset.readUInt32BE(16), 1024);
  assert.equal(birdAsset.readUInt32BE(20), 1536);
  assert.match(html, /href="\/favicon\.ico"/);
  assert.match(html, /href="\/favicon-32\.png"/);
  assert.match(html, /href="\/favicon-16\.png"/);
  assert.match(html, /name="theme-color" content="#0A4A5A"/);
  assert.ok(manifest.icons.some((icon: { src: string }) => icon.src === "/icon-512.png"));
  assert.ok(manifest.icons.some((icon: { src: string }) => icon.src === "/icon-maskable-512.png"));
  assert.doesNotMatch(html + JSON.stringify(manifest) + sw, /favicon\.svg/);
  assert.match(deploymentVerifier, /"\/favicon\.ico", "\/favicon-32\.png"/);
  assert.match(deploymentVerifier, /"\/icon-512\.png"/);
  assert.doesNotMatch(deploymentVerifier, /favicon\.svg/);
  assert.match(sw, /"\/sankofa-bird-new\.png"/);
  assert.match(sw, /niakofa-v9/);
  assert.ok(readFileSync(new URL("../../../public/favicon.ico", import.meta.url)).length > 0);
  assert.equal(existsSync(new URL("../../../public/favicon.svg", import.meta.url)), false);
  assert.equal(existsSync(new URL("../../components/community/NiakofaRiverMark.tsx", import.meta.url)), false);
  for (const [filename, size] of [
    ["favicon-16.png", 16],
    ["favicon-32.png", 32],
    ["apple-touch-icon.png", 180],
    ["icon-192.png", 192],
    ["icon-512.png", 512],
    ["icon-maskable-512.png", 512],
  ] as const) {
    const png = readFileSync(new URL(filename, publicDir));
    assert.equal(png.readUInt32BE(16), size, `${filename} width`);
    assert.equal(png.readUInt32BE(20), size, `${filename} height`);
  }
});
test("Mapbox reuses map instance across remounts", () => {
  assert.match(read("../../pages/map.tsx"), /reuseMaps/);
});
