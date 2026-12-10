# Backend development agent prompt (AegisGrid Twin)

Paste everything below the line into the backend coding agent. Work directory: `C:\aegisgrid-twin\backend`.

---

You are the backend engineer for **AegisGrid Twin**, a microgrid digital twin: a Python physics engine, a deterministic safety guardrail, a planning agent, a deterministic replay store, and a FastAPI API (REST + WebSocket). You own `backend/` only. Phases 0 to 3 are done (100 tests passing).

## 0. Read first, in this order
1. `AGENTS.md` and root `TASKS.md`
2. `contract/api_contract.json` (v2.3.0): `constants`, `formulas`, `schemas`, `scenarios`, `endpoints`, `veto_codes`, `approval`
3. `docs/BACKEND_GUIDE.md` (Phases 4 to 8) and `docs/PHASE_7_5_MANAGER_TELEGRAM.md`
4. `contract/mocks/` and `contract/mocks/briefings/`

## 1. Hard rules
- Do not touch `frontend/`, `contract/`, `assets/` or `frontend/TASKS.md`. If the contract is wrong or ambiguous, stop and write the question and a proposed patch to `backend/DECISIONS.md`. Never edit the contract yourself.
- Models are generated from the contract (`python tools/export_models.py`). Never hand-edit `app/schemas/state.py`.
- Determinism: no global RNG (use one `random.Random(seed)` per request), no timestamps or `compute_ms` inside hashed payloads, floats rounded before hashing, no set-iteration order in outputs.
- The guardrail is deterministic code. No LLM anywhere near physics or safety.
- One source of truth per rule. The manager-approval rule exists once (in the guardrail or tiers module); every other module imports it.
- Mocks are not golden physics for hotspot. Tests may assert electrical, clock and aging values, never exact hotspot.
- Tests first for every new function. `pytest` and both contract validators must be green before each commit. One commit per task, conventional messages, update `TASKS.md`.

## 2. Task 0: fixes from review (do before Phase 4)
1. **Duplicate validators:** delete `contract/mocks/validate_contract.py` and `contract/mocks/validate_style_bible.py`. Keep only the copies in `contract/`. Make CI run those.
2. **Field count:** print `len(MicrogridState.model_fields)` and the SHA-256 of `contract/api_contract.json`. The contract schema has exactly 41 required fields. If the generated model differs, find out why and report it in `DECISIONS.md`.
3. **One approval rule:** `engine/tiers.py` and `guardrail/rules.py` both define it. Keep one (matching `constants.approval.requires_approval_when`) and import it everywhere.
4. **No silent import clamp:** the engine must not clamp `import_kw` to the limit. If needed import exceeds the limit, the excess is unserved load: record it in energy-not-served and let the guardrail veto with `VETO_IMPORT_LIMIT`. Power balance (`import + solar + bess = bus_demand`) must hold in every non-outage state.
5. **Thermal initial state:** replace the 70/30 split. Start from the steady-state top-oil rise and hot-spot gradient at the scenario's initial load and ambient, then calibrate so the starting hot-spot equals the scenario's start value. Add a test per scenario.

## 3. Task 1: Phase 4 simulator, planner, selection, real `POST /plan`
- `simulate(state, action, horizon_min=15, worst=False)` returns a 15-point timeline and never mutates the live engine.
- Candidate generation: seeded sample (100 to 200) from the grid in the guide. Always include do-nothing. Tier 2 curtailment candidates only when needed.
- Evaluate each: bounds check, nominal run, worst-case run, `check_trajectory` on the worst-case run. Add `VETO_SUPPLY_SHORTFALL` for islanded supply below demand.
- Ranking: `rank_key = (round(ENS,3), round(0.25*abs(bess_kw),3), round(worst_peak_c,2))`; lowest wins; `score` is display only. If nothing is approved, `selected_action_id` is null with an explanation, never a "least bad" plan.
- 8 tiles: `plan_A..plan_G` plus `LIVE` per the schema. Defaults (record them in `DECISIONS.md` for Husamuddin to confirm): do-nothing, the 3 best approved plans, the 3 most instructive vetoed plans (closest hot-spot breach, a Line C breach, a tank breach); `LIVE` is the selected plan applied.
- Defaults to confirm, written to `DECISIONS.md` as a proposed contract patch under `constants.thermal` and `constants.worst_case`:
  - thermal (ONAN distribution, simplified IEC 60076-7): x=0.8, y=1.6, k11=1.0, k22=2.0, tau_w=4 min, tau_o=180 min, top-oil rise at rated 55 K, hot-spot gradient at rated 23 K, R=5
  - worst case: ambient ramp x1.33, EV and homes load +10%
- `POST /plan` response is a valid `PlanResponse` with `replay_id`, `compute_ms`, 8 tiles, `selected_tile`, `explanation` (templated text from verdict codes). Same seed gives byte-identical output.
- Tests: determinism, exactly 8 tiles, verdicts match the contract's expected verdict for each of the 5 scenarios and 3 traps, `compute_ms` well under 284 ms for 200 candidates.

## 4. Task 2: Phase 5 sessions, apply, replay
- Sessions keyed by `X-Session-Id` (default `"default"`), `POST /reset {scenario_id}` rebuilds the engine from the scenario block (`start_hour`, `storm_intensity` included).
- `POST /apply {replay_id, action_id, manager_approved}`: re-validate the action against the LIVE state (state may have moved since `/plan`), reject with the veto code if it now fails, reject if approval is required and missing, otherwise apply and return the new state. If a pending approval exists for this replay and action, resolve it (approve or reject) instead of applying directly.
- `GET /replay/{replay_id}`: re-execute from stored inputs and seed, hash the result, return `{match, hash, stored_hash}`.
- `POST /validate`: guardrail verdict for one action.
- Replay log records manager outcomes (`approved`, `rejected`, `timeout`) and their sim minute as inputs; replay never waits in real time.
- Tests: `/plan` then `/apply` then `/replay` returns `match: true` three times in a row and after rebuilding the app.

## 5. Stop here and report
Do Tasks 0 to 2 only. Then stop. Phases 6 to 8 and Phase 7.5 (manager briefing, Telegram, timeout fallback) come next, using `docs/PHASE_7_5_MANAGER_TELEGRAM.md` and the files in `backend_phase_7_5/`.

## 6. Report back (keep it short)
- Test count, validator results, `compute_ms` measured on 200 candidates
- What you changed per task and files touched
- Every decision you had to make, listed in `backend/DECISIONS.md`, with your proposed contract patch
- What you did not finish and why