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

test("login hero replaces the bespoke orb with the redesign artwork", () => {
  assert.doesNotMatch(login, /from-cyan-300 via-cyan-500 to-sky-700/, "old orb sphere markup is gone");
  assert.match(login, /useReducedMotion/, "login reads the reduced-motion preference");
  assert.match(login, /initial=\{reduceMotion \? false : \{ scale: 0\.8, opacity: 0 \}\}/, "hero entrance is instant under reduced motion");
  // The dormant ghost moon's entrance spring is gated too.
  assert.match(login, /initial=\{reduceMotion \? false : \{ opacity: 0, scale: 0\.4, rotate: -30 \}\}/, "ghost moon entrance is instant under reduced motion");
});

test("spirit animals orbit the hero, alive, and vanish under reduced motion", () => {
  // The flat artwork has the animals baked in, so the login layers its own
  // animated silhouettes over the image: six spirit animals (eagle,
  // elephant, sea turtle, crane, whale, lion) on a slow 48s elliptical
  // orbit, depth faked with scale/opacity, trailing echoes as light-wakes,
  // and a gentle bob so they feel alive.
  assert.match(login, /function LoginSpiritAnimals\(\)/, "spirit-animal layer component exists");
  for (const name of ["eagle", "elephant", "sea turtle", "crane", "whale", "lion"]) {
    assert.match(login, new RegExp(`name: "${name}"`), `spirit animal cast includes the ${name}`);
  }
  assert.match(login, /const SPIRIT_ORBIT_DURATION_S = 48/, "full orbit loop is slow (48s)");
  assert.match(login, /function spiritOrbitKeyframes\(/, "orbit keyframes are computed per animal");
  assert.match(login, /scale\.push\(0\.7 \+ 0\.4 \* depth\)/, "far leg shrinks, near leg grows (depth cue)");
  assert.match(login, /opacity\.push\(\(0\.15 \+ 0\.85 \* depth\) \* fade\)/, "far leg dims, near leg brightens (depth cue)");
  assert.match(login, /trail \* 16/, "echoes trail the animal along the orbit (light-wake)");
  assert.match(login, /animate=\{\{ y: \[0, -4, 0\] \}\}/, "animals bob gently so they feel alive");
  assert.match(login, /text-\[#7EBFD9\]/, "silhouettes render in Mist, the artwork's light-animal tone");
  assert.match(login, /visibilitychange/, "orbit pauses while the document is hidden");
  // Suppression: the layer is only rendered for regular-motion, full-power
  // devices — reduced motion or low-end hardware gets the static image.
  assert.match(login, /\{!reduceMotion && !isLowEnd && <LoginSpiritAnimals \/>\}/, "animal layer is suppressed under reduced motion and on low-end devices");
  assert.match(login, /useIsLowEndDevice/, "login uses the shared low-end heuristic for the gate");
});

test("login hero panel serves the redesign image responsively over a River Navy overlay", () => {
  // Full redesign artwork (orb reflecting the Global Village, spirit-animal
  // orbit, Nia's golden moon) as the login hero, in three compressed sizes.
  assert.match(login, /src="\/brand\/login-redesign-800\.webp"/, "hero image defaults to the 800w variant");
  assert.match(login, /srcSet="\/brand\/login-redesign-480\.webp 480w, \/brand\/login-redesign-800\.webp 800w, \/brand\/login-redesign-1200\.webp 1200w"/, "hero srcSet offers 480/800/1200 variants");
  assert.match(login, /sizes="\(max-width: 448px\) calc\(100vw - 3rem\), 384px"/, "hero sizes match the max-w-sm panel");
  assert.match(login, /alt="The Niakofa orb reflecting the Global Village at night/, "hero image carries descriptive alt text");
  // River Navy (#0A1C2E, board token) gradient keeps the greeting/tagline
  // legible over the artwork.
  assert.match(login, /bg-gradient-to-t from-\[#0A1C2E\] via-\[#0A1C2E\]\/45 to-transparent/, "River Navy overlay gradient sits over the image");
  // The greeting rotation and tagline render over the panel, unchanged.
  assert.match(login, /Help Today\. Pay It Forward Tomorrow\./, "tagline still renders in the hero");
  assert.match(login, /\{currentGreeting\.text\}/, "rotating greetings still render in the hero");
  // The ghost moon (dormant NiaOrb) stays on the login screen as the Nia
  // affordance, perched on the hero panel.
  assert.match(login, /<LoginGhostMoon \/>/, "ghost moon is still rendered");
  assert.match(login, /<NiaOrb size=\{38\} dormant \/>/, "ghost moon still renders the dormant NiaOrb");
});
