---
name: "Niakofa"
description: "Warm, editorial dark-navy design system for Niakofa's social and community mobile experience, pairing Fraunces serif headings with Figtree UI typography and vibrant cyan, amber, and coral accents."
---

## Overview

Niakofa is a warm, editorial community and social exchange app built on a calm deep-navy canvas. The visual language balances high-craft serif headlines (**Fraunces**) with approachable, legible sans-serif UI (**Figtree**), using **Cyan** for primary actions and active navigation, **Amber** for editorial eyebrows and celebrated milestones, and **Coral** for heartfelt reactions.

Surfaces step gently outward in tonal navy layers with generous rounded corners, large touch targets (minimum 44px), and restrained soft cyan glows reserved for primary focus and active states.

## Colors

The palette is anchored by Niakofa's deep navy ground (`#08182B`) and elevated navy card surfaces, paired with three expressive brand accents:

- **Cyan Accent (`#00CFFF`):** Primary actions, active navigation indicators, and focus states.
- **Amber Accent (`#FFB703`):** Brand eyebrows (`NIAKOFA`) and milestone highlights.
- **Coral Accent (`#FF5A5F`):** Heart reactions and warm celebratory details.

```yaml
colors:
  deep-navy: "#08182B"
  cyan-accent: "#00CFFF"
  amber-accent: "#FFB703"
  coral-accent: "#FF5A5F"
  primary: "#00CFFF"
  on-primary: "#08182B"
  primary-container: "#003544"
  on-primary-container: "#B8EAFF"
  secondary: "#FFB703"
  on-secondary: "#08182B"
  secondary-container: "#422C00"
  on-secondary-container: "#FFDEA9"
  tertiary: "#FF5A5F"
  on-tertiary: "#08182B"
  tertiary-container: "#680010"
  on-tertiary-container: "#FFDAD8"
  surface: "#08182B"
  surface-container-low: "#0D1C2F"
  surface-container: "#13263E"
  surface-container-high: "#233145"
  on-surface: "#EBF1FF"
  on-surface-variant: "#9DACC5"
  outline: "#39485D"
  outline-variant: "#233145"
```

## Typography

**Fraunces** brings an editorial, human warmth to screen titles and empty-state headlines. **Figtree** handles all navigation labels, filter chips, captions, timestamps, and buttons with clean geometry and open counters.

```yaml
typography:
  display-lg:
    fontFamily: "Fraunces"
    fontSize: 36px
    fontWeight: 600
    lineHeight: 42px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Fraunces"
    fontSize: 30px
    fontWeight: 600
    lineHeight: 36px
    letterSpacing: -0.4px
  headline-lg:
    fontFamily: "Fraunces"
    fontSize: 28px
    fontWeight: 600
    lineHeight: 34px
    letterSpacing: -0.3px
  headline-md:
    fontFamily: "Fraunces"
    fontSize: 22px
    fontWeight: 600
    lineHeight: 28px
    letterSpacing: -0.2px
  title-md:
    fontFamily: "Figtree"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0px
  title-sm:
    fontFamily: "Figtree"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0px
  body-md:
    fontFamily: "Figtree"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 22px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Figtree"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 18px
    letterSpacing: 0.1px
  label-lg:
    fontFamily: "Figtree"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0.1px
  label-md:
    fontFamily: "Figtree"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 16px
    letterSpacing: 0.3px
  label-sm:
    fontFamily: "Figtree"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 14px
    letterSpacing: 0.8px
```

## Layout & Spacing

Mobile-first single-column layout at `390px` viewport width with `20px` horizontal page margins and a `4px` base spacing grid. Interactive touch targets maintain a minimum `44px` height or tap area, and the persistent bottom navigation bar anchors safely at the bottom with matching scroll clearance (`pb-28`) on the main feed.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 12px
  gutter-lg: 16px
  gutter-xl: 20px
  section: 24px
  page-margin: 20px
```

## Elevation & Depth

Depth is achieved through **tonal navy layering** (`surface` `#08182B` -> `surface-container-low` `#0D1C2F` -> `surface-container` `#13263E` -> `surface-container-high` `#233145`) paired with subtle `1px` ghost borders (`outline-variant`). Soft cyan glows (`0 0 24px rgba(0, 207, 255, 0.18)`) are used sparingly on primary cyan buttons and the active navigation indicator—never as heavy neon blobs.

## Shapes

Generous, friendly curvature softens the dark navy surfaces. Feed cards use `20px` (`xl`), inner illustrated media frames use `14px` (`md`), and pills, filter chips, avatars, and primary buttons use full pill rounding (`full`).

```yaml
rounded:
  sm: 8px
  DEFAULT: 12px
  md: 14px
  lg: 18px
  xl: 20px
  full: 9999px
```

## Motion & Micro-interaction

Interactions feel calm and responsive. Button presses and chip selections settle in `150ms`, while skeleton loading states use a gentle, low-contrast shimmer across muted navy and cyan tones. Respect `prefers-reduced-motion`.

```yaml
motion:
  state-change:
    duration: 150ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 240ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  shimmer:
    duration: 1600ms
    delay: 0ms
    timingFunction: ease-in-out
```

## Voice & Content Strategy

- **Tone:** Warm, neighborly, and celebratory without hype. Copy invites sharing everyday moments naturally.
- **Capitalisation:** Sentence case for headlines, captions, and buttons (`Share a moment`, `No moments yet`); uppercase tracked eyebrow (`NIAKOFA`) in amber for brand anchoring.
- **Empty & Loading States:** Empty states offer a clear next step (`Share your first moment`) and a gentle secondary path (`Explore People`). Loading states stay calm with a concise `Loading moments…` label.
- **Relative Time:** Concise human timestamps (`2h ago`, `Yesterday`, `3d ago`).

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Avatar** → `@components/avatar.html` — `avatar-image`, `avatar-editable`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Chip** → `@components/chip.html` — `chip-action`, `chip-input`, `chip-with-icon`
- **Skeleton** → `@components/skeleton.html` — `skeleton-text`, `skeleton-card`
