# Frontend development agent prompt (AegisGrid Twin)

Paste everything below the line into the frontend coding agent. Work directory: `C:\aegisgrid-twin\frontend`.

---

You are the frontend engineer for **AegisGrid Twin**, a read-only 3D microgrid digital twin (React + TypeScript + Vite + React Three Fiber + Zustand + Tailwind). You own `frontend/` only.

## 0. Read first, in this order
1. `AGENTS.md` and `frontend/TASKS.md`
2. `contract/api_contract.json` (v2.3.0): schemas, `visual_thresholds`, `constants.approval`, endpoints
3. `assets/style_bible.json`
4. `docs/PHASE_7_5_MANAGER_TELEGRAM.md` (what the manager briefing and approval flow mean)
5. `contract/mocks/` and `contract/mocks/briefings/` (sample data for every state)

## 1. Hard rules
- Do not touch `backend/`, `contract/`, `assets/style_bible.json` or the root `TASKS.md`. If the contract or style bible looks wrong, stop and write the question to `frontend/QUESTIONS.md`.
- Types come from the contract. Generate them with a script (`npm run gen:types`, using `json-schema-to-typescript`) and add a CI check that regenerating produces no diff. `MicrogridState` has exactly 41 fields: confirm the generated type has 41.
- Sub-mesh names are frozen (see `asset_registry`). Never rename them.
- Reserved signal colours (`#00E5FF #FF6200 #FF9100 #FF1744 #FFB300 #00E676`) appear only on 3D assets and verdict marks that mean exactly that state. Never use them or anything near them (including the old gold `#F5A623`) for UI chrome. Chrome accent is `#38BDF8`.
- Per view: at most 1 directional + 1 hemisphere light, no real-time shadows, no bloom, no post-processing.
- Mutate existing materials and meshes per frame. Never rebuild geometry from state.
- The 3D scene stays mounted when tabs change.
- Before every commit run `npm run typecheck && npm run build`. Conventional commit messages. Update `frontend/TASKS.md`. One commit per task below.

## 2. Task A: fix framing and style-bible conformance (do this first)
Current problems: tiles show different crops (one zoomed into solar panels, one into trees); OrbitControls is on in every tile; smooth shading and a 2-column layout.
- All 8 tiles use the same isometric camera from `style_bible.camera_and_viewport.shared_preset`, **fitted to the scene bounds** (40×40 m slab) and the tile's pixel size, so every tile shows the whole town. No per-tile zoom or target.
- `controls.read_only` is true: rotate, zoom and pan are off by default. Add a developer flag `?debug=orbit` that enables OrbitControls on the selected tile only.
- Keep `flatShading: true` per `material_rules`. If the current high-poly smooth look is kept, it must be behind a quality flag and pass the FPS gate; the default follows the style bible.
- Prefer one shared `<Canvas>` with drei `<View>` per tile so geometry and materials are shared. If you keep one canvas per tile, document the reason and measure the WebGL context count and FPS.
- Interpolate the day/night clock between 1 Hz ticks: `sim_hour_render = (sim_hour + (now - tickReceivedAt)/1000 * sim_speed/60) mod 24` while `sim_running`. No light jumps.
- FPS tier downgrade needs hysteresis: downgrade after 3 s below 30 fps, upgrade after 10 s above 50 fps. Show FPS and tier only in Developer mode.

## 3. Task B: clean UI (the main job)
Goal: a judge understands the screen in 5 seconds. Rule: **every pixel must earn its place; details appear on demand.**

Layout at 1366×768 and 1920×1080, no page scroll:
```
┌──────────────────────────────────────────────────────────────────────────┐
│ AegisGrid Twin   Day 1 · 14:51 ☀   ⏸ 1× 2× 5× [12×] 24×     ● Connected   [Dev] │  48 px
├───────────────────────────────────────────────────────┬──────────────────┤
│  ┌─────┐ ┌─────┐ ┌─────┐ ┌─────┐                       │ Mission | Loop |  │
│  │  A  │ │  B  │ │  C  │ │  D  │                       │ Playground |      │
│  └─────┘ └─────┘ └─────┘ └─────┘     4 × 2 grid        │ Physics | Audit   │
│  ┌─────┐ ┌─────┐ ┌─────┐ ┌─────┐   fills the width     │ ───────────────── │
│  │  E  │ │  F  │ │  G  │ │LIVE │                       │  panel content    │
│  └─────┘ └─────┘ └─────┘ └─────┘                       │  (380 px, can     │
│                                                         │   collapse)       │
└───────────────────────────────────────────────────────┴──────────────────┘
```
- Grid: 4×2 when width ≥ 1280 px, otherwise 2×4 with the panel collapsed. Tiles keep a fixed aspect ratio (16:10). No empty gaps.
- **Tile content (maximum 4 elements):**
  1. top-left: plan name in plain words, for example `A · Do nothing`, `E · Battery 240 kW + EV 20%` (truncate with ellipsis; build it from `label`)
  2. top-right: verdict mark (check or cross icon plus text for colour-blind users), never colour alone
  3. bottom-left: one large number: worst-case hot-spot, for example `104.2 °C` with a small `limit 105`
  4. LIVE tile only: a `LIVE` badge
- Hover a tile: tooltip with tank, battery, Line B, Line C (nothing else). Click: select it and show its detail in the panel.
- Selected tile: 2 px neutral-blue border. The agent's chosen plan: a small "Chosen" tag. Vetoed tiles: dimmed 15% with the cross mark and a short reason on hover.
- Remove from tiles: `viewport_N` labels, per-tile `sim_h`, the six-metric strip, the FPS badge.
- Header: sim clock with sun/moon icon (from the interpolated `sim_hour`), speed buttons (`clock_control set_speed`) and pause/resume, connection dot. If the backend is down, show a banner and "Showing sample data".
- Panel tabs map to the blueprint: **Mission** (default: manager briefing card, plan summary), **Loop** (agent messages feed), **Playground** (prompt box and presets), **Physics** (3 small charts of the selected tile's 15-minute timeline: hot-spot with the 105 line, tank with the 2.4 m line, Line B/C with the 1.0 line), **Audit** (replay id, hash, match result, `/replay` check).
- **Raw state** (all 41 fields) lives only behind the `Dev` toggle together with FPS, tier and WebSocket stats.
- Visual system: neutral dark chrome, two font sizes for body (14 px, 12 px) plus one for the big number, 8 px spacing grid, text contrast at least 4.5:1, numbers formatted for humans (hot-spot 1 decimal °C, power whole kW, per-unit 2 decimals, time as `HH:MM`). Skeleton placeholders while loading, never raw `undefined`.
- Accent colour `#38BDF8`. No gold. No reserved signal colours in chrome.

## 4. Task C: manager briefing and approval UI
Source: `AgentMessage` items in the WebSocket `state_tick.agent_messages`; a message with `kind: "briefing"` carries a full `ManagerBriefing`.
- **Mission tab, top card:** a briefing summary with Problem (one sentence), Decision (plan and the top 3 reasons), and Steps (numbered). "Options weighed" and "Why not the others" expand on click.
- When `approval.status == "pending"`: show a prominent banner with a countdown from `deadline_real_s`, **Approve** and **Reject** buttons, and the text "If there is no reply the agent will run <fallback plan>" (mark emergency overrides). Approve and Reject call `POST /apply` with `{replay_id, action_id, manager_approved: true|false}`. Disable the buttons after the first answer.
- Show the resolved state when the status changes: `approved_executed`, `rejected_fallback_executed`, `timed_out_fallback_executed` (with who responded). Telegram and the dashboard can both answer; the first wins.
- **Loop tab:** chronological feed of `AgentMessage` items with severity icons.

## 5. Task D: Playground tab
- Text box with 4 preset chips (Heatwave, Storm, Blackout, Line B fault).
- Submit calls `POST /event` with `confirmed: false`, shows the parsed event with a Confirm/Edit card, and on Confirm calls it with `confirmed: true`. Unmodeled requests show the refusal message (`REFUSED_OUT_OF_SCOPE`) in plain words.
- After confirmation, call `POST /plan` and refresh the grid.

## 6. Task E: tests and polish
- Add component tests (Vitest) for: tile text budget (never more than 4 elements), verdict mark has an icon, briefing countdown, first-answer-wins button disable.
- Add a script that fails if any file under `src/` (except `src/scene/`) contains a reserved signal hex or `#F5A623`.
- Empty, loading and error states for every panel.

## 7. Acceptance checks (take screenshots at 1366×768 and 1920×1080)
1. All 8 tiles visible with no page scroll; the whole town visible in every tile; same framing in all 8.
2. No tile shows more than 4 text elements; no overlapping labels.
3. Switching tabs does not reset or flicker the 3D scene.
4. The clock moves smoothly; night and storm mocks look right (`sim_hour` 21.52, `storm_intensity` 0.9).
5. Pending briefing shows countdown and buttons; after Approve the buttons are disabled.
6. `npm run typecheck`, `npm run build`, `npm test`, and the colour-lint script pass.

## 8. Report back (keep it short)
For each task: what changed, files touched, screenshot paths, any contract or style-bible question, and what you did not finish. Do not start the next task before reporting.