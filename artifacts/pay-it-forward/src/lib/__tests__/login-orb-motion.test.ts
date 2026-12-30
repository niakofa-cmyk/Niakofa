import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const niaDrawer = read("../../components/NiaDrawer.tsx");
const communityCss = read("../../components/community/CommunityHomeView.css");
const login = read("../../pages/login.tsx");

test("orb shimmer keyframe no longer collides with the community skeleton shimmer", () => {
  // The orb's rotating shimmer was injected as @keyframes nia-shimmer while
  // CommunityHomeView.css defines @keyframes nia-shimmer as a
  // background-position animation — same global name, last-loaded won and
  // one of the two animations silently broke.
  assert.match(niaDrawer, /@keyframes nia-orb-shimmer/, "orb keyframes use the unique name");
  assert.match(niaDrawer, /animation: "nia-orb-shimmer 6s linear infinite"/, "orb shimmer usage renamed too");
  assert.doesNotMatch(niaDrawer, /@keyframes nia-shimmer\s*\{/, "orb no longer defines keyframes under the shared name");
  assert.doesNotMatch(niaDrawer, /animation: "nia-shimmer /, "orb no longer animates under the shared name");
  // The community skeleton shimmer keeps its own name, untouched.
  assert.match(communityCss, /@keyframes nia-shimmer/, "community CSS keeps its shimmer keyframes");
  assert.match(communityCss, /animation: nia-shimmer 1\.5s/, "community skeleton still uses nia-shimmer");
});

test("login hero orb honors prefers-reduced-motion", () => {
  assert.match(login, /useReducedMotion/, "login reads the reduced-motion preference");
  // Entrance spring, glow pulse, and both orbit rotators are gated on it.
  assert.match(login, /initial=\{reduceMotion \? false : \{ scale: 0\.8, opacity: 0 \}\}/, "hero entrance is instant under reduced motion");
  assert.match(login, /animate=\{reduceMotion \? undefined : \{\s*scale: \[1, 1\.08, 1\]/, "glow pulse is off under reduced motion");
  assert.match(login, /animate=\{reduceMotion \? undefined : \{ rotate: 360 \}\}/, "orbit 1 is static under reduced motion");
  assert.match(login, /animate=\{reduceMotion \? undefined : \{ rotate: -360 \}\}/, "orbit 2 is static under reduced motion");
  // The dormant ghost moon's entrance spring is gated too.
  assert.match(login, /initial=\{reduceMotion \? false : \{ opacity: 0, scale: 0\.4, rotate: -30 \}\}/, "ghost moon entrance is instant under reduced motion");
});

test("login hero glow has a low-end static fallback with the same look", () => {
  // NiaOrb already skips heavy layers on low-end devices via
  // useIsLowEndDevice; the hero glow now shares that heuristic instead of
  // animating a blur filter (per-frame repaint) on every device.
  assert.match(niaDrawer, /export function useIsLowEndDevice/, "low-end heuristic is shared");
  assert.match(login, /useIsLowEndDevice/, "login uses the shared low-end heuristic");
  assert.match(login, /isLowEnd \? \(/, "hero glow branches on low-end");
  assert.match(login, /radial-gradient\(circle, rgba\(34,211,238,0\.85\)/, "static glow keeps the cyan→blue→purple family");
  // The full-power animated glow is still there, unchanged, for other devices.
  assert.match(login, /bg-gradient-to-br from-cyan-400 via-blue-500 to-purple-600 blur-md/, "animated blur glow preserved for full-power devices");
});
