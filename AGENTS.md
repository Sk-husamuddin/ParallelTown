# AGENTS.md — AegisGrid Twin Backend

This file contains the working rules, context, and conventions for agents implementing the **backend** of the AegisGrid Twin project. Read this before writing code.

---

## 1. Project overview

**AegisGrid Twin** is a microgrid digital twin. The backend (this repo: `C:\aegisgrid-twin\backend`) is a FastAPI + Pydantic v2 + numpy service (Python 3.11+) that simulates a small-town microgrid, runs a grid-search planner against safety guardrails, and serves deterministic plans/replays to a Three.js frontend.

**Team roles (from the handoff guide):**
- **Nikhil** (critical path lead): visual standards, 14 reference tiles, `style_bible.json`, scenarios/traps, pitch assets.
- **Sadik** (3D frontend): Three.js / React Three Fiber models, 4×2 viewport grid, 5 UI tabs. Consumes the backend API.
- **Husamuddin** (backend & physics): FastAPI engine, IEC 60076-7 thermal model, guardrail, grid-search planner, replay store. **This repo implements Husamuddin's scope.**

**Work directory:** `C:\aegisgrid-twin` (root), backend code under `C:\aegisgrid-twin\backend`.

---

## 2. Single source of truth

`contract/api_contract.json` (version **2.2.0**, locked 2026-12-06) is the **single source of truth**.

- If code and contract disagree, **the contract wins** — or you change the contract the same day and tell the group.
- Pydantic models are **generated** from the contract, never hand-copied.
- Regenerate whenever the contract changes: `python backend/tools/export_models.py` (run from `backend/`).
- Never edit `backend/app/schemas/state.py` by hand.

The contract defines:
- Schemas: `MicrogridState`, `CandidatePlan`, `PlanResponse`
- Constants, formulas, visual thresholds
- 5 scenarios (baseline, heatwave, storm, blackout, line_b_fault) + 3 trap cases
- 10 endpoints (GET /state, POST /event/plan/validate/apply/scenarios/generate/benchmark/reset, WS /ws)

Mock payloads live in `contract/mocks/` (7 files). They are **not golden physics for `hotspot_c`** — their `hotspot_c` values were hand-set. Tests may assert electrical and clock values (power balance, feeders, solar, aging) but **never exact `hotspot_c`** against mocks.

---

## 3. Ground rules (from BACKEND_GUIDE.md §0)

1. `contract/api_contract.json` is the single source of truth.
2. Models are generated from the contract, never hand-copied.
3. Mocks are not golden physics for hotspot; never assert exact `hotspot_c` against mocks.
4. Check the venue's pre-build rule before pushing real engine code. Contract, mocks, and docs are safe to push.
5. Never let a failing test sit overnight. **Green before you sleep.**
6. Give a coding agent **one phase at a time** plus the contract path, and paste that phase's "Done when" list as its acceptance test.

---

## 4. Task tracking

`TASKS.md` at the repo root is the authoritative task board. It lists Phases 0–8 with checkboxes.

- Update `TASKS.md` when starting, completing, or blocking a task.
- Future agents should reference `TASKS.md` before picking up work.
- Mark tasks done as soon as they are complete.

---

## 5. Implementation phases (in order)

| Phase | Focus | Done when |
|---|---|---|
| **0** | Setup (requirements, pytest.ini, CI) | `pytest` runs, CI green |
| **1** | Contract-first API on mocks → Handoff 1 | All tests pass, `/state` + `/ws` work, Sadik confirms connection |
| **2** | Engine core (clock, electrical, thermal, storage, tiers, sim) | Engine from each of 5 scenario blocks runs 15 steps, no NaN, validates against MicrogridState |
| **3** | Guardrail (rules.py) | 3 trap cases give contract's listed verdicts |
| **4** | Simulator, planner, selection → Handoff 2 | `/plan` on 5 scenarios returns 8 valid tiles, deterministic with same seed |
| **5** | Sessions, apply, replay → Handoff 3 | `/plan` → `/apply` → `/replay` returns `match: true`, 3× in a row and after restart |
| **6** | Event parser, scenario generator, benchmark | `benchmark` returns 8/8, parser refuses unmodeled request |
| **7** | Live clock loop + autonomous loop → Handoff 4 | 24-hour loop at 24×, WS never stalls, smooth storm ramp |
| **8** | Hardening and freeze | All checklist items, tag `v1.0-freeze` |

Implement **one phase at a time**. Do not batch phases.

---

## 6. Key implementation constraints

- **Determinism:** one `random.Random(seed)` per request (never global RNG); no `set` iteration order in outputs; no timestamps or `compute_ms` inside hashed payloads; no `dict` built from `set`; floats rounded to 6 decimals before hashing (`app/replay/hashing.py`).
- **Performance:** `/plan` must stay well under the blueprint's 284 ms target (measured ~9 ms for 200 plans × 2 passes × 15 steps in pure Python).
- **Error contract:** out-of-scope returns HTTP 422 with a verdict code; never leak stack traces. Errors are JSON with the verdict code.
- **CORS:** allows Sadik's origin (`http://localhost:5173`); server binds `0.0.0.0` for the demo laptop.
- **Rank key:** `(round(ENS_kwh,3), round(0.25·\|bess_kw\|,3), round(worst_peak_hotspot_c,2))` — lower is better; sort by the tuple. `score = 1e12·O1 + 1e6·O2 + O3` is **display only**; never sort on it.
- **Eight tiles:** exactly 7 candidates (`plan_A`…`plan_G`) + `LIVE`. Composition: do-nothing + 3 best approved + 3 most instructive vetoed.
- **Manager approval:** required if `outage_active` or any Tier-2 curtailment (homes or school > 0). EV throttle and cold storage do not need approval.

---

## 7. Testing rules

- `pytest.ini`: `pythonpath = .`, `testpaths = tests`
- Pin pytest to `>=8,<9` (pytest-asyncio is incompatible with pytest 9.x and is not used).
- Run `pytest -q` from `backend/`.
- `test_contract_sync.py`: each mock round-trips through Pydantic unchanged.
- `test_engine_vs_mocks.py`: assert electrical, clock, and aging only — **never exact `hotspot_c`**.
- Add physics tests: solar exactly 0 at 03:00 & 21:00; pump paused drains tank 0.0016 m/s; BESS discharge lowers SoC by `kW·dt/960`; same seed twice → identical trajectories.

---

## 8. Git workflow

- Commit after each completed phase.
- Push to `origin/main` after committing.
- Commit message style: conventional commits, e.g. `feat(backend): implement phase 0 setup and phase 1 contract-first API`.
- Working tree should be clean before starting a new phase.

---

## 9. Decisions still open (to be settled and added to the contract)

1. `/state` envelope: flattened subclass (`StateResponse(MicrogridState)`) vs wrapper object.
2. Thermal constants: add `constants.thermal` to the contract.
3. Worst-case definition: add `constants.worst_case` to the contract.
4. Tile composition and manager-approval rule confirmation.
5. Diurnal profiles for ambient and loads (engine-defined; solar is the only profile fixed by the contract).

---

## 10. Useful commands

```bat
cd /d C:\aegisgrid-twin\backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
pytest -q
python tools/export_models.py   # regenerate schemas from contract
python ..\contract\validate_contract.py
python ..\contract\mocks\validate_style_bible.py
```
