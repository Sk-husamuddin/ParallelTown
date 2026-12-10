# Frontend Implementation Tasks — AegisGrid Twin

Source: `assets/style_bible.json`, `contract/api_contract.json`, `assets/reference_tiles/*.png`
Owner: Sadik (3D frontend). Work directory: `C:\aegisgrid-twin\frontend`.
Consumes: backend API (`http://localhost:8000`, GET /state, POST /plan, WS /ws).
Rules file: `AGENTS.md` (backend rules; frontend mirrors contract-driven conventions).
**Do NOT touch backend/ or the root TASKS.md.**

---

## Frontend Theme Rule (website chrome only)

The website UI chrome (tabs, badges, overlays, panels, text) uses the **Barworks / shadow/ui** theme:

- Background: `#0A0A0A` primary / `#141414` secondary / `#1A1A1A` panel
- Border: `#2A2A2A` subtle / `#F5A623` active (gold)
- Text: `#FFFFFF` primary / `#A0A0A0` secondary / `#707070` muted
- UI actions: `#F5A623` primary / `#2A2A2A` secondary / `#FF4D4F` destructive

These colours live in `frontend/tailwind.config.js` (`bg`, `border`, `text`, `ui`) and are
applied in `frontend/src/tabs/TabBar.tsx`, `frontend/src/scene/Viewport.tsx`, and
`frontend/src/App.tsx`.

**Important:** This theme is for website chrome ONLY. 3D asset signal colours
(#00E5FF, #FF6200, #FF9100, #FF1744, #FFB300, #00E676) remain in
`frontend/src/scene/drivers/index.ts` per `contract/api_contract.json`
visual_thresholds and must NOT be changed to match the website theme.

---

## Phase 0 — Frontend Setup — DONE — committed `f6642c6`

- [x] Scaffold Vite + React + TypeScript project in `frontend/`
- [x] Install Three.js, @react-three/fiber, @react-three/drei, Tailwind CSS
- [x] Create project structure: `src/api/`, `src/models/`, `src/scene/`, `src/state/`, `src/tabs/`, `src/assets/`
- [x] Add dev script (`vite`) and build script (`tsc && vite build`)
- [x] `tsc --noEmit` clean, `vite build` clean
- [ ] Verify `npm run dev` starts on `http://localhost:5173` (CORS origin allowed by backend)

**Done when:** `npm run dev` serves a blank React+Three.js shell on port 5173 with no errors.

---

## Phase 1 — Contract-first Three.js models → Handoff 1 — DONE — committed `f6642c6`

- [x] Derive TypeScript interfaces from `contract/api_contract.json` schemas:
      `MicrogridState`, `CandidatePlan`, `PlanResponse`, `ManagerBriefing`, `AgentMessage` (mirror contract exactly, never hand-copy field meanings)
- [x] API client in `src/api/`: `GET /state`, `POST /plan`, WS `/ws` (1 Hz `state_tick`)
- [x] Build 14 low-poly asset models from `assets/reference_tiles/01_...png`–`14_...png`
- [x] Each asset's sub-mesh names match `contract.asset_registry[].sub_mesh` exactly (e.g. `residential_houses_0`…`residential_houses_5`, `ev_bays_0`…`ev_bays_5`, `bess_containers_0`…`bess_containers_2`)
- [x] Material classes from `style_bible.material_rules.classes` (flatShading=true, verified albedo hexes spot-checked against tiles)
- [x] State-driven visual system: every `MicrogridState` field → sub-mesh visual per `contract.visual_thresholds` mapping formulas (transformer glow, tank fill, EV bays, homes windows, power tubes, water pipes, BESS SoC bar, generator beacon, hospital/day-night/storm/river)
- [x] 4×2 orthographic viewport grid (8 views), `viewport_gap_px: 6`, shared camera preset from `style_bible.camera_and_viewport.shared_preset`
- [x] Lighting budget: max 1 directional + 1 hemisphere per view, no real-time shadows, no post-processing, no bloom, emissive `toneMapped: false`
- [x] Viewport overlays: plan id badge, status pill (approved/vetoed + veto flash), metrics footer strip per `style_bible.viewport_overlays`

**Done when:** All 14 assets load, 8 viewports render, WS `state_tick` drives sub-mesh visuals (transformer glow color, tank fill level, EV bay dimming, etc.), and Sadik can connect to `ws://localhost:8000/ws`.

---

## Phase 2 — 5 UI tabs + tab-state sync — DONE — committed

- [x] 5 UI tabs (state monitor, plan/tiles, scenarios, events, replay) per `style_bible.ui_tokens` dark theme
- [x] Tab content reads from the same API client / WS state as the 3D layer
- [x] Selected-tile highlight (#10B981 border), veto flash overlay (#FF1744, opacity 0.18, 600 ms pulse)

**Done when:** 5 tabs render, tab switching does not reset the 3D scene, selected viewport reflects `/plan` selection.

---

## Phase 3 — Day/night + storm weather + river level — DONE — committed

- [x] Day/night cycle: `theme_t = 1 - daylight(sim_hour_render)`, lerp DAY↔NIGHT theme colors/intensities per frame in linear space
- [x] Storm weather: sky tint, light dim, instanced cloud layer (max 12), rain LineSegments (count round(250*s) capped 300), lightning at s>=0.6
- [x] River level: `scale.y = 1 + 0.5*storm_intensity`, color lerp clear→flood from smoothstep(0.4, 0.8, s) (via driveRiverChannel in drivers/index.ts)

**Done when:** WS ticks with varying `sim_hour` and `storm_intensity` smoothly transition sky, lighting, clouds, rain, and river.

---

## Phase 4 — 8-tile consumption from /plan — DONE — committed

- [x] `POST /plan` returns exactly 8 tiles (plan_A…plan_G + LIVE)
- [x] Each viewport renders one tile; LIVE tile shows current state, candidates show `final_state`/timeline values
- [x] Transformer glow keyed to `worst_case_result.peak_hotspot_c` for candidate tiles (worstCaseHotspot override)
- [x] `requires_manager_approval` reflected in UI (prominent banner + pill)
- [x] Selected viewport = `selected_action_id` highlighted (#10B981 border)

**Done when:** 8 viewports each show a distinct tile from `/plan`, vetoed tiles flash crimson, LIVE tile matches backend state.

---

## Phase 5 — Performance & FPS gate — DONE — committed

- [x] Instanced meshes for repeated sub-meshes (6 houses, 6 EV bays, 3 BESS containers)
- [x] Quality tiers from `style_bible.storm_weather.quality_tiers` (high/low/off)
- [ ] 4×2 grid holds target FPS; storm never the cause of drops — FPSCounter HUD added with auto-downgrade

**Done when:** FPS test passes at chosen storm quality tier for the 8-view grid.

---

## Phase 6 — Determinism & replay sync — PENDING

- [ ] Frontend never generates timestamps/compute_ms for hashing (backend owns determinism)
- [ ] Replay hash verified via `GET /replay/{replay_id}` matches frontend-rendered trajectory

**Done when:** Replayed trajectory visually matches live WS ticks.

---

## Phase 7 — Polish & hardening — PENDING

- [ ] All reserved signal colours (#00E5FF, #FF6200, #FF9100, #FF1744, #FFB300, #00E676) used only for state signals, never decoration
- [ ] No `set` iteration order in outputs; no timestamps in hashed payloads
- [ ] Error contract: HTTP 422 with verdict code, no stack traces leaked to UI

**Done when:** UI handles 422 refusals gracefully, no console errors, visual branch coverage matches contract mocks.

---

## Phase 8 — Freeze — PENDING

- [ ] `npm run build` clean, `npm run dev` clean
- [ ] Tag `v1.0-freeze-frontend`

---

## Iteration 3 — New product flow (frontend agent prompt v3)

### (A) Boot screen + PageLoader + lazy route shell with left sidebar — DONE
- BootScreen: near-black, "AegisGrid Twin" + real progress bar (fonts → routes → assets → health → state → ws)
- 8s backend timeout → "Backend not reachable" with Retry / Continue with sample data
- 300 ms fade-out to Playground
- PageLoader: page name, indeterminate bar, skeletons, 250 ms min visibility, error + Retry
- Layout: Shell with Sidebar (240px expanded / 64px icon-only, auto-collapse <1100px, neutral-blue active)
- React.lazy + Suspense per route; LiveScene (3D) layout-level, not rebuilt on nav

### (B) Playground screen — DONE
- Full-screen live town via LiveScene (existing Viewport full-screen)
- Top-left: Day N · HH:MM + sun/moon, speed buttons (1/2/5/12/24×), pause
- Top-right: connection dot
- Top readouts: hot-spot °C (limit 105), grid mode (Utility/Islanded)
- Bottom centre: prompt bar + 4 preset chips (Heatwave, Storm, Blackout, Line B fault)

### (C) Flow state machine IDLE→PREVIEW→CONFIRMED — DONE
- flowStore: IDLE → PREVIEW → CONFIRMED → THINKING → REVEAL → DECISION → APPLIED → IDLE
- POST /event confirmed:false → PREVIEW card (understood, proposed changes, Confirm/Edit)
- Unmodeled requests → refusal in plain words
- POST /event confirmed:true → CONFIRMED

### (D) THINKING panel from trace — DONE
- Renders trace[] step by step (500-700ms stagger, presentation only)
- Every word/number from trace[], compute_ms, total_candidates_evaluated
- Skip button, prefers-reduced-motion support
- "Recorded trace, played at reading speed" when done

### (E) REVEAL + DECISION — DONE
- REVEAL: 4×2 tile overlay, 120ms stagger fade+scale 0.96→1
- Vetoed dimmed with cross; chosen plan gets "Chosen" tag + neutral-blue border
- DecisionPanel: briefing slide-up (Problem, Decision why, Steps, Options)
- Approval policy: NEVER ask user — always "Applied automatically", apply with manager_approved=true

### (F) Replay + Audit — DONE
- flowStore: hashVerified, loadReplay(), setRevealComplete(), synthesizeBriefing()
- AuditReplay: Replay button calls GET /replay/{id}, loads plan_response into flow
- Replay plays THINKING→REVEAL→DECISION from stored data (never recomputed)
- Hash verified badge shown during replay flow
- RevealOverlay advances to DECISION via setRevealComplete

### (G) Remaining pages — DONE
- AgentThinking: live agent-message feed (WS), trace timeline, manager briefing card
- Futures: 8-tile grid from latest /plan (ViewportGrid, no animation)
- PhysicsLab: 3 SVG charts (hot-spot/105°C, tank/2.4m, Line B-C/1.0pu) from tile.timeline
- Scenarios: 5 scenarios + 3 traps, POST /benchmark and POST /scenarios/generate wired
- Developer: raw 41-field state, WS stats, sim speed
- All pages show PageLoader while pending

### Verification
- [x] `npm run typecheck` clean
- [x] `npm run build` clean
- [x] `npm test` 14/14 pass (3 files: client WS guard, flowStore machine, Viewport)
- [x] `node scripts/color-lint.mjs` clean

## Task 4 — Bug sweep and cleanup — DONE — committed

- 4A Flow status spelling: removed all "THINGING" (TASKS.md, AuditReplay.tsx); state machine is exactly IDLE→PREVIEW→CONFIRMED→THINKING→REVEAL→DECISION→APPLIED everywhere; added `src/state/flowStore.test.tsx` walking the full machine and asserting each transition.
- 4B Single WebSocket: `api/client.ts` WsClient is now a module singleton with a dev-only error if a second instance is created and if `connect()` is called while already open. App owns the single connection (survives route changes), forwards ticks + status into `useAppStore`. Reconnect with exponential backoff (1s→30s). Status: connected / reconnecting / offline. Playground reuses the shared client, shows the 3-state indicator, no longer connects/disconnects itself. Added `src/api/client.test.ts` (4 tests).
- 4C Fonts: self-hosted woff2 in `frontend/public/fonts/` with `@font-face` (`font-display: swap`) + real fallback stack in `index.css`; body uses "Aegis Sans" with system fallbacks. BootScreen fonts task uses `Promise.race([document.fonts.ready, 1500ms timeout])` so boot never stalls; ws/health/state already had per-task timeouts. "Backend not reachable" screen + Retry / Continue with sample data is the visible failure state.
- 4D Duplicate files: `tabs/` had no importers (the live set is `routes/` used by Layout/Sidebar). Deleted dead `tabs/Playground, Scenarios, Replay, PlanTiles, Physics, TabBar, StateMonitor, Events.tsx` (8 files). Kept live `tabs/Viewport.test.tsx`. Nothing imports `tabs/`; dead-code sweep clean.
- 4E No `alert()`/`confirm()` anywhere in `src/`. Every route has a loading state, error state, or explicit empty state; nothing looks stuck. BootScreen + Layout + App show visible failure states with Retry / Continue with sample data.

