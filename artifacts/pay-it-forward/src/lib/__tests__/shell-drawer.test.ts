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
  assert.ok(manifest.icons.some((i: { src: string; sizes: string }) => i.src === "/brand/niakofa-logo-master-app-192.png" && i.sizes === "192x192"));
  assert.ok(manifest.icons.some((i: { purpose: string }) => i.purpose === "maskable"));
  const sw = read("../../../public/sw.js");
  assert.match(sw, /pathname\.startsWith\("\/api\/"\)/);
  assert.match(sw, /Navigation HTML is never cached/);
  assert.match(sw, /"\/brand\/niakofa-logo-master-maskable-512\.png"/);
  assert.ok(manifest.icons.every((icon: { src: string }) => !icon.src.includes("detailed-secondary")));
  const navBlock = sw.slice(sw.indexOf('request.mode === "navigate"'), sw.indexOf("// Static assets"));
  assert.doesNotMatch(navBlock, /cache\.put/);
});
test("locked color-pop master drives shell, favicon, and PWA raster icons", () => {
  const html = read("../../../index.html");
  const manifest = JSON.parse(read("../../../public/manifest.json"));
  const sw = read("../../../public/sw.js");
  const deploymentVerifier = read("../../../../../scripts/src/verify-platform-deployment.mjs");
  const generator = read("../../../../../scripts/src/generate-niakofa-logo-assets.mjs");
  const masterAsset = readFileSync(new URL("../../../public/brand/niakofa-logo-master.webp", import.meta.url));
  const smallMasterAsset = readFileSync(new URL("../../../public/brand/niakofa-logo-master-128.webp", import.meta.url));
  const detailedSecondaryAsset = readFileSync(new URL("../../../public/brand/niakofa-logo-detailed-secondary.webp", import.meta.url));
  const publicDir = new URL("../../../public/", import.meta.url);
  const smallSurfaces = [
    read("../../components/BottomNav.tsx"),
    read("../../components/DesktopSidebar.tsx"),
    read("../../components/MobileNavDrawer.tsx"),
    read("../../components/community/CommunitySocialShell.tsx"),
    read("../../components/community/CommunityHomeLaunchPanel.tsx"),
    html,
    JSON.stringify(manifest),
    sw,
    generator,
    deploymentVerifier,
  ].join("\n");
  assert.equal(manifest.background_color, "#F8F3E9");
  assert.equal(manifest.theme_color, "#083D4C");
  assert.equal(
    createHash("sha256").update(masterAsset).digest("hex"),
    "b76af8ac968975bd4e8737ca1bda4914424c58e995306083bb83a618d796784b",
  );
  assert.equal(masterAsset.subarray(0, 4).toString(), "RIFF");
  assert.equal(masterAsset.subarray(8, 12).toString(), "WEBP");
  assert.equal(
    createHash("sha256").update(detailedSecondaryAsset).digest("hex"),
    "36205b98958878dac09a91623d755db98285456d40a0e1ada71ec2660a814d7e",
  );
  assert.equal(
    createHash("sha256").update(smallMasterAsset).digest("hex"),
    "958f6d33917ef9392c21d7c25404c2d24f224444227a266ef9d54e642647f6ea",
  );
  assert.match(generator, /const master = resolve\(publicDir, "brand\/niakofa-logo-master\.webp"\)/);
  for (const derivative of [
    'brandedPng("favicon-16.png")',
    'brandedPng("favicon-32.png")',
    'brandedPng("apple-touch-180.png")',
    'brandedPng("app-192.png")',
    'brandedPng("app-512.png")',
    'brandedPng("maskable-512.png")',
    "niakofa-logo-master.ico",
    "niakofa-logo-master-128.webp",
  ]) {
    assert.ok(generator.includes(derivative), `${derivative} is generated from the master`);
  }
  assert.match(html, /href="\/brand\/niakofa-logo-master\.ico"/);
  assert.match(html, /href="\/brand\/niakofa-logo-master-favicon-32\.png"/);
  assert.match(html, /href="\/brand\/niakofa-logo-master-favicon-16\.png"/);
  assert.match(html, /href="\/brand\/niakofa-logo-master-apple-touch-180\.png"/);
  assert.match(html, /name="theme-color" content="#083D4C"/);
  assert.ok(manifest.icons.every((icon: { src: string }) => icon.src.startsWith("/brand/niakofa-logo-master-")));
  assert.ok(manifest.icons.some((icon: { src: string }) => icon.src === "/brand/niakofa-logo-master-app-512.png"));
  assert.ok(manifest.icons.some((icon: { src: string }) => icon.src === "/brand/niakofa-logo-master-maskable-512.png"));
  assert.doesNotMatch(smallSurfaces, /niakofa-logo-detailed-secondary\.webp/);
  assert.doesNotMatch(smallSurfaces, /sankofa-bird-new\.png|favicon\.svg/);
  assert.match(sw, /"\/brand\/niakofa-logo-master-128\.webp"/);
  assert.match(sw, /"\/brand\/niakofa-logo-master-maskable-512\.png"/);
  assert.match(sw, /niakofa-v10/);
  assert.doesNotMatch(sw, /"(?:\/favicon-(?:16|32)\.png|\/apple-touch-icon\.png|\/icon-(?:192|512|maskable-512)\.png)"/);
  assert.match(deploymentVerifier, /"\/brand\/niakofa-logo-master\.webp"/);
  assert.match(deploymentVerifier, /"\/brand\/niakofa-logo-master-128\.webp"/);
  assert.match(deploymentVerifier, /"\/brand\/niakofa-logo-master-maskable-512\.png"/);
  assert.match(deploymentVerifier, /"\/brand\/niakofa-logo-master-favicon-16\.png"/);
  assert.match(deploymentVerifier, /"\/brand\/niakofa-logo-master-app-192\.png"/);
  assert.ok(readFileSync(new URL("../../../public/favicon.ico", import.meta.url)).length > 0);
  assert.equal(existsSync(new URL("../../../public/favicon.svg", import.meta.url)), false);
  assert.equal(existsSync(new URL("../../../public/brand/niakofa-logo-detailed-secondary.webp", import.meta.url)), true);
  assert.equal(existsSync(new URL("../../components/community/NiakofaRiverMark.tsx", import.meta.url)), false);
  for (const [brandedPath, compatibilityPath] of [
    ["brand/niakofa-logo-master-favicon-16.png", "favicon-16.png"],
    ["brand/niakofa-logo-master-favicon-32.png", "favicon-32.png"],
    ["brand/niakofa-logo-master-apple-touch-180.png", "apple-touch-icon.png"],
    ["brand/niakofa-logo-master-app-192.png", "icon-192.png"],
    ["brand/niakofa-logo-master-app-512.png", "icon-512.png"],
    ["brand/niakofa-logo-master-maskable-512.png", "icon-maskable-512.png"],
    ["brand/niakofa-logo-master.ico", "favicon.ico"],
  ] as const) {
    const branded = readFileSync(new URL(brandedPath, publicDir));
    const compatibilityAlias = readFileSync(new URL(compatibilityPath, publicDir));
    assert.equal(
      createHash("sha256").update(branded).digest("hex"),
      createHash("sha256").update(compatibilityAlias).digest("hex"),
      `${compatibilityPath} is a master-derived compatibility alias`,
    );
  }
  for (const [filename, size] of [
    ["brand/niakofa-logo-master-favicon-16.png", 16],
    ["brand/niakofa-logo-master-favicon-32.png", 32],
    ["brand/niakofa-logo-master-apple-touch-180.png", 180],
    ["brand/niakofa-logo-master-app-192.png", 192],
    ["brand/niakofa-logo-master-app-512.png", 512],
    ["brand/niakofa-logo-master-maskable-512.png", 512],
  ] as const) {
    const png = readFileSync(new URL(filename, publicDir));
    assert.equal(png.readUInt32BE(16), size, `${filename} width`);
    assert.equal(png.readUInt32BE(20), size, `${filename} height`);
  }
});
test("Mapbox reuses map instance across remounts", () => {
  assert.match(read("../../pages/map.tsx"), /reuseMaps/);
});
