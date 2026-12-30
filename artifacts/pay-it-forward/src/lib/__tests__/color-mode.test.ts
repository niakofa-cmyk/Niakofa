import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { applyColorMode, COLOR_MODE_KEY, readColorMode } from "../color-mode.js";

const themeStyles = readFileSync(new URL("../../index.css", import.meta.url), "utf8");
const profileStyles = readFileSync(new URL("../../pages/profile.css", import.meta.url), "utf8");
const profilePage = readFileSync(new URL("../../pages/profile.tsx", import.meta.url), "utf8");
const riverShellStyles = readFileSync(new URL("../../components/community/river-community-slice.css", import.meta.url), "utf8");

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255);
  const [red, green, blue] = channels.map((channel) => (
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  ));
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(foreground: string, background: string): number {
  const [lighter, darker] = [relativeLuminance(foreground), relativeLuminance(background)]
    .sort((left, right) => right - left);
  return (lighter + 0.05) / (darker + 0.05);
}

function withBrowserMocks(
  run: (state: {
    dark: { value: boolean };
    styles: Record<string, string>;
    stored: Map<string, string>;
    meta: { content: string; setAttribute: (name: string, value: string) => void };
  }) => void,
) {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const stored = new Map<string, string>();
  const darkState = { value: false };
  const styles: Record<string, string> = {};
  const meta = {
    content: "",
    setAttribute(name: string, value: string) {
      if (name === "content") this.content = value;
    },
  };
  const mockDocument = {
    documentElement: {
      classList: {
        toggle(name: string, force?: boolean) {
          if (name === "dark") darkState.value = Boolean(force);
        },
      },
      style: styles,
    },
    querySelector: () => meta,
  } as unknown as Document;
  const mockStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
  } as Storage;

  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: mockDocument,
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: mockStorage,
  });

  try {
    run({ dark: darkState, styles, stored, meta });
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument);
    else Reflect.deleteProperty(globalThis, "document");
    if (previousStorage) Object.defineProperty(globalThis, "localStorage", previousStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

test("mode changes update the root backdrop, inherited color, theme bar, and saved choice", () => {
  withBrowserMocks(({ dark, styles, stored, meta }) => {
    applyColorMode("light");
    assert.equal(dark.value, false);
    assert.equal(styles.colorScheme, "light");
    assert.equal(styles.background, "#F8F3E9");
    assert.equal(styles.color, "#0A1C2E");
    assert.equal(meta.content, "#F8F3E9");
    assert.equal(stored.get(COLOR_MODE_KEY), "light");
    assert.equal(readColorMode(), "light");

    applyColorMode("dark");
    assert.equal(dark.value, true);
    assert.equal(styles.colorScheme, "dark");
    assert.equal(styles.background, "#0A1C2E");
    assert.equal(styles.color, "#F8F3E9");
    assert.equal(meta.content, "#0A1C2E");
    assert.equal(stored.get(COLOR_MODE_KEY), "dark");
    assert.equal(readColorMode(), "dark");
  });
});

test("a missing stored preference defaults to dark mode", () => {
  withBrowserMocks(() => {
    assert.equal(readColorMode(), "dark");
  });
});

test("Profile text and filled accent controls meet readable contrast in both app themes", () => {
  assert.ok(contrastRatio("#006b7f", "#f8fafc") >= 4.5, "light Profile links need readable contrast");
  assert.ok(contrastRatio("#00cfff", "#08182b") >= 4.5, "dark Profile links need readable contrast");
  assert.ok(contrastRatio("#b4232f", "#ffffff") >= 4.5, "light destructive text needs readable contrast");
  assert.ok(contrastRatio("#ff7b80", "#0f243b") >= 4.5, "dark destructive text needs readable contrast");
  assert.ok(contrastRatio("#08182b", "#00cfff") >= 4.5, "navy text must remain readable on cyan actions");
  assert.ok(contrastRatio("#08182b", "#ff5a5f") >= 4.5, "navy text must remain readable on coral actions");
  assert.ok(contrastRatio("#B3392F", "#F8F3E9") >= 4.5, "Error on Warm Cream meets WCAG AA");
  assert.ok(contrastRatio("#F8F3E9", "#B3392F") >= 4.5, "Warm Cream on Error meets WCAG AA");

  assert.match(profileStyles, /--profile-link:\s*#006b7f/);
  assert.match(profileStyles, /\.dark \.nia-profile\s*\{[^}]*--profile-link:\s*#00cfff/s);
  assert.match(profileStyles, /html:not\(\.dark\) \.nia-profile \.text-destructive \{\s*color:\s*#b4232f;/);
  assert.match(profileStyles, /\.dark \.nia-profile \.text-destructive \{\s*color:\s*#ff7b80;/);
  assert.match(themeStyles, /--primary:\s*193\.2 81% 16\.5%;/);
  assert.match(themeStyles, /\.dark\s*\{[\s\S]*--primary:\s*187\.1 80\.8% 40\.8%;/);
  assert.equal((themeStyles.match(/--destructive:\s*4\.5 58\.4% 44\.3%;/g) ?? []).length, 2);
  assert.equal((themeStyles.match(/--destructive-foreground:\s*40 51\.7% 94\.3%;/g) ?? []).length, 2);
  assert.doesNotMatch(themeStyles, /--chart-[1-5]:\s*4\.5 58\.4% 44\.3%/);
  // Light-mode Profile hero is always the dark navy gradient: its identity
  // must stay Warm Cream and its supporting text Mist — the global light-mode
  // .text-primary/.text-muted-foreground overrides (Deep Flow, 1.46:1 on navy)
  // must not win on specificity inside the hero.
  assert.ok(contrastRatio("#7EBFD9", "#0A1C2E") >= 4.5, "Mist on River Navy meets WCAG AA");
  assert.ok(contrastRatio("#7EBFD9", "#083D4C") >= 4.5, "Mist on Deep Flow meets WCAG AA");
  assert.ok(contrastRatio("#F8F3E9", "#0A1C2E") >= 4.5, "Warm Cream on River Navy meets WCAG AA");
  assert.ok(contrastRatio("#083D4C", "#0A1C2E") < 4.5, "Deep Flow on River Navy is the failure being guarded");
  assert.match(profileStyles, /html:not\(\.dark\) \.nia-profile \.nia-profile__hero \.nia-profile__identity \{ color: var\(--river-cream\); \}/);
  assert.match(profileStyles, /html:not\(\.dark\) \.nia-profile \.nia-profile__hero \.text-primary \{ color: var\(--river-mist\); \}/);
  assert.match(profileStyles, /html:not\(\.dark\) \.nia-profile \.nia-profile__hero \.text-muted-foreground \{ color: var\(--river-mist\); \}/);

  // Light-mode Profile surfaces: the base .nia-profile block sets the
  // Tailwind semantic vars to the dark navy palette in both modes, so the
  // light block must restore the light values or bg-background inputs
  // (City/Neighborhood), bg-card cards and bg-muted tabs render navy
  // under River Navy text (dark-on-navy, audit-lane failure on e9f6e40).
  assert.ok(contrastRatio("#0A1C2E", "#F8F3E9") >= 4.5, "River Navy text on Warm Cream surfaces meets WCAG AA");
  assert.ok(contrastRatio("#083D4C", "#7EBFD9") >= 4.5, "Deep Flow muted text on Mist tab fill meets WCAG AA");
  assert.match(profileStyles, /html:not\(\.dark\) \.nia-profile \{\s*--background: 40 51\.7% 94\.3%;/);
  assert.match(profileStyles, /--card: 40 51\.7% 94\.3%;\s*--card-foreground: 210 64\.3% 11%;/);
  assert.match(profileStyles, /--muted: 197\.1 54\.5% 67\.3%;\s*--muted-foreground: 193\.2 81% 16\.5%;/);

  // Dark-mode community shell header: the river header rules were authored
  // on the light board only, so the dark header must override them with AA
  // foregrounds — Cream brand/search text and full-strength Mist for the
  // search placeholder, magnifier and bell/menu icon buttons (audit-lane
  // contrast sweep, pinned 28514ce: placeholder/magnifier near-invisible,
  // bell/menu low contrast in dark mode).
  assert.ok(contrastRatio("#F8F3E9", "#083D4C") >= 4.5, "Warm Cream search text on Deep Flow field meets WCAG AA");
  assert.match(riverShellStyles, /html\.dark \.nk-river-header \{[^}]*background: color-mix\(in srgb, var\(--river-navy\) 96%, transparent\);/s);
  assert.match(riverShellStyles, /html\.dark \.nk-river-brand \{ color: var\(--river-cream\); \}/);
  assert.match(riverShellStyles, /html\.dark \.nk-river-brand-line \{ color: var\(--river-mist\); \}/);
  assert.match(riverShellStyles, /html\.dark \.nk-river-shell \.nk-community-v4-search input \{[^}]*background: var\(--river-deep\);[^}]*color: var\(--river-cream\);/s);
  assert.match(riverShellStyles, /html\.dark \.nk-river-header input::placeholder \{ color: var\(--river-mist\); \}/);
  assert.match(riverShellStyles, /html\.dark \.nk-river-header label > svg \{ color: var\(--river-mist\); \}/);
  assert.match(riverShellStyles, /html\.dark \.nk-river-shell \.nk-community-v4-icon-button \{[^}]*color: var\(--river-mist\);/s);

  assert.match(profilePage, /data-testid="profile-appearance"/);
  assert.match(profilePage, /<ColorModeSwitch ariaLabel="Profile color mode" \/>/);
  assert.match(profilePage, /className="nia-profile__account-details space-y-3 p-4"/);
});