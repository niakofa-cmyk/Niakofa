#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const publicDir = resolve(workspaceRoot, "artifacts/pay-it-forward/public");
const master = resolve(publicDir, "brand/niakofa-logo-master.webp");

function render(args) {
  execFileSync("magick", args, { stdio: "inherit" });
}

function renderPng(size, destination) {
  render([
    master,
    "-resize",
    `${size}x${size}`,
    "-strip",
    "-define",
    "png:compression-level=9",
    resolve(publicDir, destination),
  ]);
}

const brandedPng = (filename) => `brand/niakofa-logo-master-${filename}`;

render([
  master,
  "-resize",
  "128x128",
  "-strip",
  "-define",
  "webp:method=6",
  "-quality",
  "92",
  resolve(publicDir, "brand/niakofa-logo-master-128.webp"),
]);

renderPng(16, brandedPng("favicon-16.png"));
renderPng(32, brandedPng("favicon-32.png"));
renderPng(180, brandedPng("apple-touch-180.png"));
renderPng(192, brandedPng("app-192.png"));
renderPng(512, brandedPng("app-512.png"));

render([
  master,
  "-resize",
  "410x410",
  "-gravity",
  "center",
  "-background",
  "#F7F1E3",
  "-extent",
  "512x512",
  "-strip",
  "-define",
  "png:compression-level=9",
  resolve(publicDir, brandedPng("maskable-512.png")),
]);

render([
  master,
  "-strip",
  "-define",
  "icon:auto-resize=16,32,48",
  resolve(publicDir, "brand/niakofa-logo-master.ico"),
]);

for (const [branded, compatibilityAlias] of [
  [brandedPng("favicon-16.png"), "favicon-16.png"],
  [brandedPng("favicon-32.png"), "favicon-32.png"],
  [brandedPng("apple-touch-180.png"), "apple-touch-icon.png"],
  [brandedPng("app-192.png"), "icon-192.png"],
  [brandedPng("app-512.png"), "icon-512.png"],
  [brandedPng("maskable-512.png"), "icon-maskable-512.png"],
  ["brand/niakofa-logo-master.ico", "favicon.ico"],
]) {
  copyFileSync(resolve(publicDir, branded), resolve(publicDir, compatibilityAlias));
}
