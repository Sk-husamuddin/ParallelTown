---
name: "AegisGrid Twin — Swiss-Grid Engineering Instrument"
description: "Tactile, flat Swiss-grid light-mode design system for industrial microgrid and hydro-electrical digital twin control interfaces, pairing Inter and IBM Plex Mono with 1px architectural borders and 2px micro-radii."
---

## Overview

AegisGrid Twin is a precision engineering instrument for operating an autonomous microgrid and hydro-electrical digital twin. Inspired by Teenage Engineering hardware and Linear light mode, the interface prioritizes calm, high-density legibility over decorative flair. Warm architectural off-white canvases ground the workspace, crisp white inspector panels and cards sit flush against 1px structural rules, and tabular monospace telemetry keeps every thermal, electrical, and hydraulic reading aligned to the pixel.

## Colors

The palette is 90% monochrome black (`#111111`) and warm architectural grays (`#F4F4F0`, `#ECECE6`, `#D8D8D2`, `#6E6E68`), reserving color strictly for operational state:

- **Primary (`#111111`):** High-contrast ink for primary actions, active labels, and telemetry values.
- **Cobalt Blue (`#0055FF`):** Active toggles, selected filters, and interactive focus states.
- **Signal Orange (`#FF4D00`):** Thermal alerts, active Playground rail indicator, and high-priority warnings.
- **Approved Green (`#0D8A4E`) / Veto Red (`#D92D20`):** Deterministic guardrail pass/veto states and pipeline verification.

```yaml
colors:
  primary: "#111111"
  on-primary: "#FFFFFF"
  cobalt-blue: "#0055FF"
  on-cobalt-blue: "#FFFFFF"
  signal-orange: "#FF4D00"
  signal-orange-text: "#AE3200"
  signal-orange-bg: "#FFEDE8"
  approved-green: "#0D8A4E"
  approved-text: "#00522B"
  approved-bg: "#EFFAF3"
  veto-red: "#D92D20"
  veto-text: "#93000A"
  veto-bg: "#FFEDEA"
  warn-amber: "#B45309"
  warn-bg: "#FEF3C7"
  hydro-cyan: "#0E7490"
  hydro-bg: "#ECFEFF"
  surface: "#FFFFFF"
  on-surface: "#111111"
  surface-canvas: "#F4F4F0"
  on-surface-canvas: "#111111"
  surface-cad: "#ECECE6"
  on-surface-cad: "#111111"
  surface-muted: "#E4E3DB"
  on-surface-muted: "#474742"
  muted: "#6E6E68"
  outline: "#D8D8D2"
  outline-strong: "#ACABA5"
  viewport-dark: "#141619"
  on-viewport-dark: "#F4F4F0"
```

## Typography

Headings and UI labels use **Inter** for clean geometric clarity, while all telemetry values, timestamps, plan IDs, agent badges, and numeric readouts use **IBM Plex Mono** with tabular figures (`tabular-nums`). Sized for 1920×1080 projector legibility: body text is `>= 14px` and all labels/badges are `>= 12px`.

```yaml
typography:
  headline-lg:
    fontFamily: "Inter"
    fontSize: 22px
    fontWeight: 600
    lineHeight: 28px
    letterSpacing: -0.3px
  headline-md:
    fontFamily: "Inter"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: -0.2px
  headline-sm:
    fontFamily: "Inter"
    fontSize: 15px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: -0.1px
  body-md:
    fontFamily: "Inter"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 22px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Inter"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Inter"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 18px
    letterSpacing: 0px
  label-md:
    fontFamily: "Inter"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.2px
  label-sm:
    fontFamily: "Inter"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 16px
    letterSpacing: 0.3px
  mono-lg:
    fontFamily: "IBM Plex Mono"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: -0.2px
  mono-md:
    fontFamily: "IBM Plex Mono"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 18px
    letterSpacing: 0px
  mono-sm:
    fontFamily: "IBM Plex Mono"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 17px
    letterSpacing: 0.1px
  mono-xs:
    fontFamily: "IBM Plex Mono"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.2px
```

## Layout & Spacing

Desktop-first 1920×1080 engineering shell built on a strict 4px base unit:
- **Top Utility Header:** Fixed `48px` height, `1px solid #D8D8D2` bottom border, white `#FFFFFF` surface.
- **Labelled Left Navigation:** Fixed `208px` width, `1px solid #D8D8D2` right border, white `#FFFFFF` surface with clear text labels and icons.
- **Main Workspace:** Fluid canvas (`#F4F4F0`) with `20px`–`24px` gutters and dark framed 3D viewport placeholders (`#141619`).

```yaml
spacing:
  gutter-2xs: 4px
  gutter-xs: 8px
  gutter-sm: 12px
  gutter-md: 16px
  gutter-lg: 20px
  gutter-xl: 24px
  section: 32px
```

## Elevation & Depth

Zero drop shadows, zero gradients, and zero backdrop blur. Hierarchy is established strictly through surface contrast (`#ECECE6` CAD viewport -> `#F4F4F0` canvas -> `#FFFFFF` panels and cards) and crisp `1px solid #D8D8D2` hairline borders.

## Shapes

Sharp, machined `2px` micro-corner radius across buttons, cards, badges, inputs, and sliders. Circular `9999px` radii are reserved exclusively for live status dots and pipeline checkmark dots.

```yaml
rounded:
  none: 0px
  sm: 2px
  DEFAULT: 2px
  md: 2px
  lg: 4px
  full: 9999px
```

## Motion & Micro-interaction

Fast, crisp, mechanical state transitions. Interactive controls respond immediately without spring bounce or decorative looping.

```yaml
motion:
  state-change:
    duration: 100ms
    delay: 0ms
    timingFunction: ease-out
  panel-toggle:
    duration: 180ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
```

## Voice & Content Strategy

Direct, deterministic, and technical. Use uppercase monospace for system headers, plan IDs (`PLAN_A`), status tags (`APPROVED`, `VETOED: THERMAL`), and role badges (`[GRID]`, `[HOSP]`, `[BESS]`, `[HYDRO]`). Keep telemetry units explicit (`°C`, `kW`, `%`, `ms`) and use tabular numbers everywhere.

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Slider** → `@components/slider.html` — `slider-continuous`, `slider-discrete`, `slider-range`
- **Toggle** → `@components/toggle.html` — `toggle-standard`, `toggle-label`, `toggle-description`
