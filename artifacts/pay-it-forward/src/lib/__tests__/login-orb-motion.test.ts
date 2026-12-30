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

test("login keeps the reduced-motion gates the bespoke orb era established", () => {
  assert.doesNotMatch(login, /from-cyan-300 via-cyan-500 to-sky-700/, "old orb sphere markup is gone");
  assert.match(login, /useReducedMotion/, "login reads the reduced-motion preference");
  assert.match(login, /initial=\{reduceMotion \? false : \{ scale: 0\.8, opacity: 0 \}\}/, "hero entrance is instant under reduced motion");
  // The dormant ghost moon's entrance spring is gated too.
  assert.match(login, /initial=\{reduceMotion \? false : \{ opacity: 0, scale: 0\.4, rotate: -30 \}\}/, "ghost moon entrance is instant under reduced motion");
});

test("spirit animals orbit the center orb, alive, and vanish under reduced motion", () => {
  // The flat artwork has the animals baked in, so the login layers its own
  // animated silhouettes around the living center orb: six spirit animals
  // (eagle, elephant, sea turtle, crane, whale, lion) on a slow 48s
  // elliptical orbit, depth faked with scale/opacity, and a gentle bob so
  // they feel alive.
  assert.match(login, /function LoginSpiritAnimals\(\)/, "spirit-animal layer component exists");
  for (const name of ["eagle", "elephant", "sea turtle", "crane", "whale", "lion"]) {
    assert.match(login, new RegExp(`name: "${name}"`), `spirit animal cast includes the ${name}`);
  }
  assert.match(login, /const SPIRIT_ORBIT_DURATION_S = 48/, "full orbit loop is slow (48s)");
  assert.match(login, /function spiritOrbitKeyframes\(/, "orbit keyframes are computed per animal");
  assert.match(login, /scale\.push\(0\.7 \+ 0\.4 \* depth\)/, "far leg shrinks, near leg grows (depth cue)");
  assert.match(login, /opacity\.push\(\(0\.15 \+ 0\.85 \* depth\) \* fade\)/, "far leg dims, near leg brightens (depth cue)");
  assert.match(login, /animate=\{\{ y: \[0, -4, 0\] \}\}/, "animals bob gently so they feel alive");
  assert.match(login, /text-\[#7EBFD9\]/, "silhouettes render in Mist, the artwork's light-animal tone");
  assert.match(login, /visibilitychange/, "orbit pauses while the document is hidden");
  // Suppression: the layer is only rendered for regular-motion, full-power
  // devices — reduced motion or low-end hardware gets the static image.
  assert.match(login, /\{!reduceMotion && !isLowEnd && <LoginSpiritAnimals \/>\}/, "animal layer is suppressed under reduced motion and on low-end devices");
  assert.match(login, /useIsLowEndDevice/, "login uses the shared low-end heuristic for the gate");
});

test("each animal is a single silhouette trailing a comet wake and stardust, never ghost copies", () => {
  // DeAndre's correction (2026-12-30): the old light-wake rendered two
  // fading echo copies of each silhouette behind the animal, which read
  // as three or four duplicate whales/turtles per animal. The echoes are
  // gone — exactly one SpiritOrbiter per animal — replaced by a comet
  // wake (a short gradient arc of light, not an animal shape) and sparse
  // stardust motes.
  assert.equal(login.split("<SpiritOrbiter").length - 1, 1, "orbiter renders exactly once (one silhouette per animal)");
  assert.match(login, /<SpiritOrbiter animal=\{animal\} \/>/, "the single orbiter is the animal itself");
  assert.doesNotMatch(login, /trail \* 16/, "ghost echo phase offsets are gone");
  assert.doesNotMatch(login, /trail=\{/, "no trail/echo orbiter variants remain");
  assert.doesNotMatch(login, /trail: 0 \| 1 \| 2/, "the echo trail prop type is gone");
  // Comet wake: one per animal, an SVG arc segment with a gradient stroke
  // that is brightest at the animal and fully transparent within ~70° of
  // arc — a wake, never a continuous ring or track.
  assert.equal(login.split("<SpiritCometWake").length - 1, 1, "comet wake renders once per animal in the layer map");
  assert.match(login, /function SpiritCometWake\(/, "comet wake component exists");
  assert.match(login, /function spiritWakeKeyframes\(/, "wake keyframes are computed per animal");
  assert.match(login, /spirit-wake-\$\{animal\.name\}/, "each wake carries its own gradient");
  assert.match(login, /<linearGradient/, "wake is a gradient-stroked arc");
  assert.match(login, /stopColor="#7EBFD9"/, "wake fades through Mist");
  assert.match(login, /stopColor="#14A8BC" stopOpacity="0"/, "wake dissolves to fully transparent River Cyan");
  assert.match(login, /d="M160 36 Q84 54 10 44"/, "wake is a short arc segment behind the animal, not a full ellipse");
  assert.match(login, /Math\.atan2\(SPIRIT_ORBIT_RY \* Math\.cos\(a\), -SPIRIT_ORBIT_RX \* Math\.sin\(a\)\)/, "wake frame aligns to the ellipse tangent (streams behind the direction of travel)");
  assert.match(login, /opacity\.push\(0\.1 \+ 0\.5 \* depth\)/, "wake dims and shrinks with the far leg, like the animal");
  // Stardust: a fixed sparse set of motes per animal, twinkling on short
  // cycles, Mist on the far leg warming to gold on the near pass.
  assert.equal(login.split("<SpiritMote").length - 1, 1, "stardust motes render once per animal in the layer map");
  assert.match(login, /const SPIRIT_MOTES_PER_ANIMAL = 8/, "a fixed sparse set of motes per animal (no particle loop)");
  assert.match(login, /function SpiritMote\(/, "stardust mote component exists");
  assert.match(login, /const SPIRIT_MOTE_MIST: \[number, number, number\] = \[126, 191, 217\]/, "motes are Mist on the far leg");
  assert.match(login, /const SPIRIT_MOTE_GOLD: \[number, number, number\] = \[232, 201, 100\]/, "motes warm to gold on the near pass");
  assert.match(login, /opacity: \[0, 1, 0\]/, "motes twinkle in and out instead of persisting");
  assert.match(login, /scale: \[0\.55, 1, 0\.45\]/, "motes shrink as they fade");
  assert.match(login, /twinkleDuration: 1\.6 \+ rand\(5\) \* 0\.9/, "mote twinkle cycles stay in the 1.6–2.5s shed-light range");
  assert.match(login, /phaseDeg - mote\.lagDeg/, "motes ride the orbit at lags behind their animal, along the wake");
});

test("the village itself is the login screen — full-viewport backdrop, no framed picture", () => {
  // DeAndre's correction (2026-12-30): the merged redesign framed the
  // artwork inside the hero section. The village-only artwork (no orb, no
  // animals, no moon) now IS the screen — a fixed full-viewport backdrop
  // behind the main login and the forgot-password flow, in three
  // compressed sizes.
  assert.match(login, /function LoginVillageBackdrop\(\)/, "village backdrop component exists");
  assert.match(login, /src="\/brand\/login-village-1200\.webp"/, "backdrop defaults to the 1200w variant");
  assert.match(login, /srcSet="\/brand\/login-village-800\.webp 800w, \/brand\/login-village-1200\.webp 1200w, \/brand\/login-village-1600\.webp 1600w"/, "backdrop srcSet offers 800/1200/1600 variants");
  assert.match(login, /sizes="100vw"/, "backdrop sizes span the viewport");
  assert.match(login, /fixed inset-0 overflow-hidden bg-\[#0A1C2E\]/, "backdrop layer is fixed, full-viewport, on a River Navy field");
  assert.match(login, /object-cover object-bottom/, "backdrop covers edge to edge, anchored so the village stays at the bottom");
  // River Navy scrim keeps the form, toggle, and footer legible (WCAG AA)
  // over the artwork.
  assert.match(login, /bg-gradient-to-b from-\[#0A1C2E\]\/80 via-\[#0A1C2E\]\/45 to-\[#0A1C2E\]\/88/, "River Navy scrim gradient sits over the backdrop");
  // The framed hero picture panel from PR #99 is gone.
  assert.doesNotMatch(login, /login-redesign-800\.webp/, "framed hero image no longer renders");
  assert.doesNotMatch(login, /aspect-\[4\/5\]/, "no framed 4/5 hero panel remains");
  // Every login surface renders over the village.
  assert.equal(login.split("<LoginVillageBackdrop />").length - 1, 2, "backdrop renders on the main login and the forgot-password flow");
});

test("the reflection orb is back dead center — a living sphere, not a still picture", () => {
  assert.match(login, /function LoginCenterOrb\(/, "center orb component exists");
  // The sphere's surface is the orb region of the canonical artwork, cropped
  // by background math (orb center 49.9%/37.3%, diameter ~34.0% of the
  // square artwork → 305% size at 49.85%/30.95% position, slight overscan).
  assert.match(login, /backgroundImage: "url\(\\"\/brand\/login-redesign-1200\.webp\\"\)"/, "orb texture is the canonical artwork");
  assert.match(login, /backgroundSize: "305%"/, "orb texture is scaled so the artwork's orb fills the circle");
  assert.match(login, /backgroundPosition: "49\.85% 30\.95%"/, "orb texture is positioned on the artwork's orb");
  assert.match(login, /overflow-hidden rounded-full/, "texture is clipped to a sphere");
  // Alive: the texture drifts/breathes on a very slow loop, the glow halo
  // pulses, and sphere shading (highlight + inset shadow) makes it 3D.
  assert.match(login, /scale: \[1\.14, 1\.19, 1\.14\]/, "orb texture breathes (slow scale drift)");
  assert.match(login, /duration: 44/, "orb drift loop is very slow (44s)");
  assert.match(login, /inset_0_-20px_32px_rgba\(8,61,76,0\.55\)/, "sphere carries Deep Flow inset shading");
  // The original orb's satellite dots are back: 8s and 12s counter-rotating.
  assert.match(login, /animate=\{still \? undefined : \{ rotate: 360 \}\}/, "first satellite orbits when motion is allowed");
  assert.match(login, /animate=\{still \? undefined : \{ rotate: -360 \}\}/, "second satellite counter-orbits when motion is allowed");
  assert.match(login, /duration: 8, repeat: Infinity, ease: "linear"/, "first satellite keeps the original 8s period");
  assert.match(login, /duration: 12, repeat: Infinity, ease: "linear"/, "second satellite keeps the original 12s period");
  // Still under reduced motion / low-end: one gate stills drift, glow, and
  // satellites together.
  assert.match(login, /const still = reduceMotion \|\| isLowEnd/, "orb stills under reduced motion and on low-end devices");
  assert.match(login, /<LoginCenterOrb reduceMotion=\{reduceMotion\} isLowEnd=\{isLowEnd\} \/>/, "orb stage wires the motion gates through");
});

test("spirit animals orbit the center orb itself, and the greeting and ghost moon survive the rebuild", () => {
  // Orbiters are centered on the orb (the layer fills the orb stage), not
  // on a hero panel.
  assert.match(login, /top: "50%"/, "orbiters are centered on the center orb");
  assert.match(login, /const SPIRIT_ORBIT_RX = 118/, "orbit radius hugs the center orb");
  // The greeting rotation and tagline render under the orb, unchanged.
  assert.match(login, /Help Today\. Pay It Forward Tomorrow\./, "tagline still renders under the orb");
  assert.match(login, /\{currentGreeting\.text\}/, "rotating greetings still render under the orb");
  assert.match(login, /text-\[#F8F3E9\]/, "greeting renders in Warm Cream over the village");
  // The ghost moon (dormant NiaOrb) stays on the login screen as the Nia
  // affordance, perched at the orb's top-right.
  assert.match(login, /<LoginGhostMoon \/>/, "ghost moon is still rendered");
  assert.match(login, /<NiaOrb size=\{38\} dormant \/>/, "ghost moon still renders the dormant NiaOrb");
});
