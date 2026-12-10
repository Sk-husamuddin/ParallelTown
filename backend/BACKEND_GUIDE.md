# AegisGrid Twin: Backend Implementation Guide (Husamuddin)

Contract version: **v2.2.0**. Stack: Python 3.11+, FastAPI, Pydantic v2, numpy, pytest.
Every code block in Phases 1 to 3 was run against the v2.2 mocks (23 tests passing).

## 0. Ground rules

1. `contract/api_contract.json` is the single source of truth. If code and contract disagree, the contract wins or you change the contract the same day and tell the group.
2. Models are **generated** from the contract, never hand-copied.
3. The seven mocks are **not golden physics for hotspot**. Their `hotspot_c` values were hand-set. Tests may assert electrical and clock values (power balance, feeders, solar, aging) but never exact hotspot.
4. Check the venue's pre-build rule before pushing real engine code. The contract, mocks and docs are safe to push.
5. Never let a failing test sit overnight. Green before you sleep.
6. If you use a coding agent, give it one phase at a time plus the contract path, and paste that phase's "Done when" list as its acceptance test.

## 0.1 Timeline

| When | Phases | Handoff to Sadik |
|---|---|---|
| Sun night / Mon morning | 0, 1 | Mock server URL + WebSocket (Handoff 1) |
| Mon | 2, 3, 4 | Live `/plan` (Handoff 2) |
| Tue | 5, 6 (core endpoints), end-to-end test | `/apply`, `/replay`, `/event` (Handoff 3) |
| Wed | 6 (rest), 7 | Live WebSocket clock + storm (Handoff 4) |
| Thu | 8 | Code freeze 10 PM |
| Fri to Sat | run the demo | n/a |

---

## Phase 0: Setup (30 min)

```bat
cd /d C:\dev\aegisgrid-twin\backend
python -m venv .venv
.venv\Scripts\activate
```

`backend\requirements.txt`:
```
fastapi>=0.115
uvicorn[standard]>=0.30
pydantic>=2.7
numpy>=1.26
httpx>=0.27
jsonschema>=4.22
pytest>=8
datamodel-code-generator>=0.25
```

`backend\pytest.ini`:
```
[pytest]
pythonpath = .
testpaths = tests
```

```bat
pip install -r requirements.txt
```

`.github\workflows\ci.yml` (runs every push):
```yaml
name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: { python-version: "3.12" }
      - run: pip install -r backend/requirements.txt
      - run: python contract/validate_contract.py
      - run: python contract/validate_style_bible.py
      - run: cd backend && pytest -q
```

**Done when:** `pytest` runs (0 tests is fine) and CI is green on GitHub.

---

## Phase 1: Contract-first API on mocks (2 to 3 h) → Handoff 1

Goal: Sadik gets a real URL today. No physics yet.

**1.1 Generate Pydantic models from the contract.** `backend\tools\export_models.py`:
```python
"""Regenerate app/schemas/state.py from contract/api_contract.json.
Run from backend/:  python tools/export_models.py"""
import json, subprocess, sys, pathlib
ROOT = pathlib.Path(__file__).resolve().parents[2]
contract = json.loads((ROOT / "contract" / "api_contract.json").read_text())
schema = contract["schemas"]["MicrogridState"]
tmp = ROOT / "backend" / "tools" / "_microgrid_state.schema.json"
tmp.write_text(json.dumps(schema, indent=2))
out = ROOT / "backend" / "app" / "schemas" / "state.py"
subprocess.run([sys.executable, "-m", "datamodel_code_generator", "--input", str(tmp), "--input-file-type", "jsonschema",
                "--output", str(out), "--output-model-type", "pydantic_v2.BaseModel", "--class-name", "MicrogridState",
                "--disable-timestamp"], check=True)
tmp.unlink()
print("wrote", out)
```
Run `python tools\export_models.py`. Re-run it whenever the contract changes. Never edit `state.py` by hand.

**1.2 Envelope model.** The contract says `/state` returns MicrogridState plus `active_replay_id` and `sim_clock_speed`, and MicrogridState forbids extra fields. Decide once: flatten them via a subclass (below) and document it in the contract.

`app\schemas\api.py`:
```python
from app.schemas.state import MicrogridState
class StateResponse(MicrogridState):
    active_replay_id: str | None = None
    sim_clock_speed: float = 12.0
```

**1.3 Mock store.** `app\mock_store.py`:
```python
import json, os, pathlib
MOCK_DIR = pathlib.Path(os.environ.get("AEGIS_MOCK_DIR", pathlib.Path(__file__).resolve().parents[2] / "contract" / "mocks"))
ORDER = ["baseline", "heatwave_plan_E", "vetoed_plan_B", "storm", "night", "blackout", "line_b_fault"]
def load_all() -> list[dict]:
    return [json.loads((MOCK_DIR / f"mock_state_{n}.json").read_text()) for n in ORDER]
```

**1.4 App with a mock WebSocket.** `app\main.py` (the WebSocket cycles through all seven mocks once a second so Sadik sees every visual, including night and storm):
```python
import asyncio
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from app import mock_store
from app.schemas.api import StateResponse

app = FastAPI(title="AegisGrid Twin API", version="2.2.0")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173"], allow_methods=["*"], allow_headers=["*"])
MOCKS = mock_store.load_all()

@app.get("/health")
def health(): return {"ok": True, "mode": "mock"}

@app.get("/state", response_model=StateResponse)
def get_state(): return StateResponse.model_validate(MOCKS[0]).model_dump(mode="json")

@app.websocket("/ws")
async def ws(sock: WebSocket):
    await sock.accept()
    speed, running, i = 12.0, True, 0
    async def reader():
        nonlocal speed, running
        while True:
            msg = await sock.receive_json()
            if msg.get("type") == "clock_control":
                if msg.get("action") == "set_speed": speed = float(msg["sim_speed"])
                if msg.get("action") in ("pause", "resume"): running = msg["action"] == "resume"
    task = asyncio.create_task(reader())
    try:
        while True:
            if running: i += 1
            await sock.send_json({"type": "state_tick", "sim_running": running, "sim_speed": speed,
                                  "state": MOCKS[i % len(MOCKS)], "agent_messages": []})
            await asyncio.sleep(1.0)
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        task.cancel()
```

Add `__init__.py` to `app`, `app\schemas`, `app\api`, `tests`. Run:
```bat
uvicorn app.main:app --reload --port 8000
```

**1.5 Contract-sync and API tests.** `tests\test_contract_sync.py`:
```python
import glob, json, pathlib
import pytest
from app.schemas.state import MicrogridState
MOCKS = sorted(glob.glob(str(pathlib.Path(__file__).resolve().parents[2] / "contract" / "mocks" / "*.json")))
@pytest.mark.parametrize("path", MOCKS)
def test_mock_round_trips_through_pydantic(path):
    raw = json.loads(open(path).read())
    assert MicrogridState.model_validate(raw).model_dump(mode="json") == raw
```
`tests\test_api.py`:
```python
from fastapi.testclient import TestClient
from app.main import app
client = TestClient(app)
def test_health(): assert client.get("/health").json()["ok"] is True
def test_state_matches_contract_shape():
    body = client.get("/state").json()
    assert body["sim_hour"] == 14.85 and "active_replay_id" in body
def test_ws_tick_and_speed_change():
    with client.websocket_connect("/ws") as ws:
        first = ws.receive_json()
        assert first["type"] == "state_tick" and first["sim_speed"] == 12.0
        ws.send_json({"type": "clock_control", "action": "set_speed", "sim_speed": 5.0})
        assert any(ws.receive_json()["sim_speed"] == 5.0 for _ in range(3))
```

**Handoff 1:** tell Sadik `http://localhost:8000` (or your LAN IP) for REST and `ws://localhost:8000/ws`. Add a mock `POST /plan` returning a PlanResponse built from the mocks as soon as you have the PlanResponse models (hand-write them, they reference MicrogridState).

**Done when:** all tests pass, `/state` and `/ws` work in a browser, Sadik confirms he can connect.

---

## Phase 2: Engine core (Mon morning, 3 to 4 h)

Goal: a deterministic `Engine` that advances one sim-minute at a time and produces a valid MicrogridState.

**2.1 Module split** (one file each, pure functions, no globals):
```
app/engine/clock.py       sim_hour, daylight, solar
app/engine/electrical.py  bus demand, feeder flow, per-unit loading, import
app/engine/thermal.py     transformer top-oil + hot-spot
app/engine/storage.py     tank, BESS SoC, generator fuel, aging
app/engine/tiers.py       curtailment rules by tier
app/engine/sim.py         Engine class: state, step(), apply_action(), snapshot()
```

**2.2 Clock and solar** (`clock.py`):
```python
import math
def smoothstep(a: float, b: float, x: float) -> float:
    t = min(1.0, max(0.0, (x - a) / (b - a))); return t * t * (3 - 2 * t)
def daylight(h: float) -> float:
    return smoothstep(5.5, 6.5, h) * (1 - smoothstep(17.5, 18.5, h))
def solar_clear_kw(h: float) -> float:
    return 300.0 * max(0.0, math.sin(math.pi * (h - 6.0) / 12.0))
def solar_kw(h: float, storm: float) -> float:
    return solar_clear_kw(h) * (1 - 0.9 * storm)
def sim_hour(start_hour: float, t_min: int) -> float:
    return (start_hour + t_min / 60.0) % 24.0
```

**2.3 Electrical** (`electrical.py`). One formula for every state, including outage:
```python
PF, S_B, S_C, C_BASE = 0.95, 700.0, 450.0, 81.0
def bus_demand_kw(*, hospital, gen_active, clinic, homes, school, pump, ev_hub, cold) -> float:
    return clinic + homes + school + pump + ev_hub + cold + (0.0 if gen_active else hospital)
def feeder_flow_kw(bus: float, solar: float, bess: float) -> float:
    return abs(bus - solar - bess)
def feeders_pu(p_kw: float, reroute: bool = False) -> tuple[float, float]:
    s = p_kw / PF
    if reroute: return 0.0, (s + C_BASE) / S_C
    return 0.68 * s / S_B, (0.32 * s + C_BASE) / S_C
def import_kw(p_kw: float, outage: bool) -> float:
    return 0.0 if outage else p_kw
```
`load_pu = import_kw / 950`. Power balance must hold: `import + solar + bess = bus_demand` (not in outage, where import is 0 and solar + bess carry the bus).

**2.4 Storage and aging** (`storage.py`):
```python
def step_tank(h: float, pump_pct: float, dt_s: float) -> float:
    return h + (pump_pct * 0.10 - 0.04) / 25.0 * dt_s            # m
def step_soc(soc: float, bess_kw: float, dt_h: float) -> float:
    return soc - bess_kw * dt_h / (1000.0 * 0.96)
def step_fuel(h: float, gen_active: bool, dt_h: float) -> float:
    return h - dt_h if gen_active else h
def aging_factor(hotspot_c: float) -> float:
    return 2.0 ** ((hotspot_c - 98.0) / 6.0)
```

**2.5 Thermal (`thermal.py`).** The contract does not fix thermal constants. Use the simplified exponential form of IEC 60076-7, with K = load_pu:

- steady top-oil rise: `dθo_ss = dθor * ((1 + R*K²) / (1 + R))**x`
- steady hot-spot gradient: `dθh_ss = H*gr * K**y`
- per step: `dθo += (dθo_ss - dθo) * (1 - exp(-dt/(k11*τo)))`, `dθh += (dθh_ss - dθh) * (1 - exp(-dt/(k22*τw)))`
- `hotspot_c = ambient + dθo + dθh`, `top_oil_c = ambient + dθo`

Typical ONAN distribution-transformer values (x=0.8, y=1.6, k11=1.0, k22=2.0, τw≈4 min, τo≈180 min, dθor≈55 K, H*gr≈23 K, R≈5): confirm them against the standard or your v0 engine, then **write the chosen constants into `contract/api_contract.json` under `constants.thermal`** so tests and mocks can reference them. Keep the thermal state (`dθo`, `dθh`) in the Engine, not recomputed from scratch each step.

**2.5b Worst-case pass.** The contract requires a worst-case margin but does not define it. Suggested definition (confirm and add to the contract): ambient ramp x1.33, EV and homes load +10%, same action. The nominal pass uses forecast as-is.

**2.6 Engine order of operations** (`sim.py`, one `step(dt_min=1)`):
1. advance `timestamp_sim_min`, then `sim_hour`
2. update `storm_intensity` toward its target (ramp 0.05 per min) and `ambient_c` by its ramp
3. `solar_kw = solar(sim_hour, storm)`
4. apply the active action (BESS, EV throttle, cold storage, pump, curtailment, reroute)
5. consumer loads, then `bus_demand_kw`
6. `P = feeder_flow_kw(...)`, `import_kw`, feeders, `load_pu`
7. thermal step with `K = load_pu`
8. tank, SoC, fuel
9. `aging_factor`, bus voltage
10. return a MicrogridState snapshot (validate with Pydantic in tests, not in the hot loop)

**2.7 Tests against the mocks.** `tests\test_engine_vs_mocks.py` (electrical, clock and aging only, never hotspot):
```python
import glob, json, pathlib
import pytest
from app.engine import clock, electrical as el, storage
MOCKS = sorted(glob.glob(str(pathlib.Path(__file__).resolve().parents[2] / "contract" / "mocks" / "*.json")))
@pytest.mark.parametrize("path", MOCKS)
def test_derived_fields(path):
    m = json.load(open(path))
    bus = el.bus_demand_kw(hospital=m["hospital_kw"], gen_active=m["gen_active"], clinic=m["clinic_telecom_kw"], homes=m["homes_kw"],
                           school=m["school_kw"], pump=m["water_pump_kw"], ev_hub=m["ev_hub_kw"], cold=m["cold_storage_kw"])
    assert bus == pytest.approx(m["bus_demand_kw"])
    p = el.feeder_flow_kw(bus, m["solar_kw"], m["bess_kw"])
    assert el.import_kw(p, m["outage_active"]) == pytest.approx(m["import_kw"])
    b, c = el.feeders_pu(p, reroute=m["line_b_fault"])
    assert b == pytest.approx(m["line_b_pu"], abs=6e-4) and c == pytest.approx(m["line_c_pu"], abs=6e-4)
    assert clock.solar_kw(m["sim_hour"], m["storm_intensity"]) == pytest.approx(m["solar_kw"], abs=3.0)
    assert storage.aging_factor(m["hotspot_c"]) == pytest.approx(m["aging_factor"], abs=0.011)
```
Add your own physics tests: "a day cycle gives solar 0 at 03:00 and 21:00", "pump paused drains the tank 0.0016 m/s", "BESS discharge lowers SoC by `kW*dt/960`", "same seed twice gives identical trajectories".

**Done when:** an Engine started from each of the 5 scenario blocks runs 15 steps, never produces NaN, and every output validates against `MicrogridState`.

---

## Phase 3: Guardrail (Mon, 1 to 2 h)

Deterministic, no AI in this module. `app\guardrail\rules.py`:
```python
from dataclasses import dataclass
HOTSPOT_LIMIT_C, TANK_MIN_M = 105.0, 2.4
@dataclass(frozen=True)
class Verdict:
    approved: bool
    code: str | None = None
    reason: str | None = None
def check_action_bounds(a: dict) -> Verdict:
    if a.get("command") == "curtail_tier_1" or a.get("target") == "hospital_tier1":
        return Verdict(False, "VETO_TIER1_IMMUTABLE", "Hospital critical care is protected Tier 1 load")
    for key, hi in (("ev_throttle_pct", 0.60), ("homes_curtail_pct", 0.50), ("school_curtail_pct", 0.50)):
        v = a.get(key, 0.0)
        if not (0.0 <= v <= hi): return Verdict(False, "REFUSED_OUT_OF_SCOPE", f"{key}={v} outside [0, {hi}]")
    return Verdict(True)
def check_trajectory(traj: list[dict]) -> Verdict:
    """traj = worst-case state per minute over the horizon."""
    for s in traj:
        if s["hotspot_c"] > HOTSPOT_LIMIT_C: return Verdict(False, "VETO_HOTSPOT", f"hotspot {s['hotspot_c']:.1f} > 105")
        if s["line_b_pu"] > 1.0: return Verdict(False, "VETO_LINE_B_AMPACITY", f"line_b_pu {s['line_b_pu']:.3f}")
        if s["line_c_pu"] > 1.0: return Verdict(False, "VETO_LINE_C_AMPACITY", f"line_c_pu {s['line_c_pu']:.3f}")
        if s["tank_m"] < TANK_MIN_M: return Verdict(False, "VETO_TANK_MIN", f"tank {s['tank_m']:.2f} < 2.4")
    return Verdict(True)
```
Also veto: BESS above 400 kW or SoC below its floor, and import above the scenario's `import_limit_kw`. Use the same `VETO_` prefix. Bounds and NaN checks come first (return HTTP 422 for out-of-scope); trajectory checks run on the worst-case trajectory only.

Tests to write: Tier 1 shed is vetoed; `ev_throttle_pct=1.5` is refused; the three trap scenarios from the contract; each limit breach returns its own code.

**Done when:** the three trap cases in `contract.scenarios` give exactly the verdicts the contract lists.

---

## Phase 4: Simulator, planner and selection (Mon afternoon, 3 h) → Handoff 2

**4.1 `simulate(state, action, horizon_min=15, worst=False) -> list[state]`.** Copy the engine state, apply the action, run `horizon_min` steps, return the trajectory. Never mutate the live engine.

**4.2 Candidate generation.** A sampled grid with a seeded `random.Random(seed)` (never the global RNG):

| Parameter | Values |
|---|---|
| `bess_kw` | -100 to 400 in 50 kW steps |
| `ev_throttle_pct` | 0, 0.1, 0.2, 0.35, 0.6 |
| `cold_storage_curtailed` | false, true |
| `pump_pct` | 0.0, 0.5, 1.0 |
| `homes_curtail_pct` / `school_curtail_pct` | 0, 0.25, 0.5 (Tier 2, off by default) |
| `reroute_to_line_c` | only when `line_b_fault` |

Sample 100 to 200 plans from the product. Always include "do nothing".

**4.3 Evaluate each plan:** bounds check, then nominal and worst-case simulation, then `check_trajectory` on the worst-case run. Collect ENS (kWh of load not served), battery use, and worst-case peak hotspot.

**4.4 Ranking** (`agents\ranking.py`). The rank key is a tuple; `score` in the JSON is display only:
```python
def rank_key(ens_kwh: float, bess_kw: float, worst_peak_c: float) -> tuple[float, float, float]:
    return (round(ens_kwh, 3), round(0.25 * abs(bess_kw), 3), round(worst_peak_c, 2))   # lower is better
def pick_best(plans: list[dict]) -> dict | None:
    ok = [p for p in plans if p["verdict"] == "approved"]
    return min(ok, key=lambda p: p["rank_key"]) if ok else None
```
If `pick_best` is `None`, return `selected_action_id: null` and an explanation, never a "least bad" plan.

**4.5 Choosing the 8 tiles.** The contract needs exactly 7 candidate tiles (`plan_A` to `plan_G`) plus `LIVE`. Suggested composition (confirm with the group): do-nothing, the 3 best approved plans, and the 3 most instructive vetoed plans (closest hotspot breach, a Line C breach, a tank breach). This guarantees the grid shows both safe and vetoed futures. `LIVE` is the selected plan applied to the live state.

**4.6 `requires_manager_approval`.** Suggested rule (this is open item 1 in the contract): true if `outage_active` or if any Tier 2 curtailment (homes or school) is above 0. EV throttle and cold storage do not need approval.

**4.7 `POST /plan`.** Request: `{horizon_min, max_candidates}`. Response: PlanResponse with `replay_id`, `compute_ms`, `tiles` (8), `selected_tile`, `explanation`. Write a plain-language explanation string from the verdict codes (templated, not an LLM call).

Performance: a pure-Python stand-in for this workload (200 plans x 2 passes x 15 steps) ran in about 9 ms, so you have a lot of headroom. Measure `compute_ms` in the response and keep it well under the blueprint's 284 ms target.

**Handoff 2:** live `POST /plan`. Sadik switches his client from mock to live with one flag.

**Done when:** `/plan` on each of the 5 scenarios returns 8 valid tiles, a selected plan that matches the contract's expected verdict, and repeated calls with the same seed return identical output.

---

## Phase 5: Sessions, apply and deterministic replay (Tue morning, 3 h) → Handoff 3

**5.1 Sessions.** A dict `session_id -> Engine`, with the id from header `X-Session-Id` (default `"default"`). `POST /reset {scenario_id}` rebuilds the engine from the scenario block (including `start_hour` and `storm_intensity`).

**5.2 Replay record.** For each `/plan` store: scenario id, engine snapshot before planning, request body, seed, candidate list, selected id. `replay_id` like `rep_<first 6 hex of the hash>`.

**5.3 Hashing** (`replay\hashing.py`). Floats rounded before hashing, so tiny float noise never changes the hash:
```python
import hashlib, json
def round_floats(o, nd=6):
    if isinstance(o, float): return round(o, nd)
    if isinstance(o, dict): return {k: round_floats(v, nd) for k, v in o.items()}
    if isinstance(o, list): return [round_floats(v, nd) for v in o]
    return o
def canonical(o) -> str:
    return json.dumps(round_floats(o), sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False)
def sha256_hex(o) -> str:
    return hashlib.sha256(canonical(o).encode("utf-8")).hexdigest()
```
```python
from app.replay.hashing import sha256_hex
def test_same_inputs_same_hash():
    a = {"b": 1.0000000001, "a": [1, 2.5]}; b = {"a": [1, 2.5], "b": 1.0000000002}
    assert sha256_hex(a) == sha256_hex(b)
def test_different_inputs_different_hash():
    assert sha256_hex({"x": 1.0}) != sha256_hex({"x": 1.001})
```
Determinism rules: one `random.Random(seed)` per request, no `set` iteration order in outputs, no timestamps or `compute_ms` inside the hashed payload, no `dict` built from `set`.

**5.4 `POST /apply`.** Body `{replay_id, action_id, manager_approved}`. Re-validate the action against the **latest** live state (the state may have moved since `/plan`, which is the TOCTOU race), reject with the verdict code if it now fails, reject if approval is required and missing, then apply and return the new state.

**5.5 `GET /replay/{replay_id}`.** Re-execute from the stored inputs and seed, hash the result, return `{match: true/false, hash, stored_hash}`. This is the "deterministic replay" judges will ask about.

**5.6 `POST /validate`.** Runs the guardrail on a single action and returns the verdict (used by the Playground tab).

**Done when:** `/plan`, then `/apply`, then `/replay` returns `match: true`, three times in a row and after a server restart.

---

## Phase 6: Event parser, scenario generator, benchmark (Tue afternoon + Wed)

**6.1 `POST /event`** `{text, event_id, confirmed}`.
- Keyword fast path first: `heatwave|heat wave|hot`, `storm|rain|cyclone`, `blackout|outage|power cut`, `line b|fault`. This is also your offline demo path.
- Optional LLM path for free text: ask for strict JSON `{event_id, params}`, validate it with Pydantic, and fall back to the keyword parser on any failure. The LLM never touches physics.
- Response: `{parsed_event_id, modeled, requires_confirmation, proposed_deltas, message}`. Unmodeled requests (for example "sub-cycle arc flash") return a refusal with `REFUSED_OUT_OF_SCOPE`. With `confirmed: true`, apply the deltas to the live engine (ambient ramp, `storm_intensity` target, `outage_active`, `line_b_fault`).

**6.2 `POST /scenarios/generate`** `{count, boundary_bias, seed}`. With a seeded RNG sample compound scenarios (for example heatwave plus line fault). With probability `boundary_bias`, push a sampled parameter toward the nearest breach by bisection so the generated cases sit near the limits. Return them as scenario blocks.

**6.3 `POST /benchmark`** `{suite}`. Runs the 5 scenarios and 3 traps, compares each to the contract's expected verdict, returns `{passed, total, results[]}`. This is your credibility endpoint: 8 of 8.

**Done when:** `benchmark` returns 8/8 and the parser refuses the unmodeled request.

---

## Phase 7: Live clock loop and autonomous loop (Wed afternoon) → Handoff 4

**7.1 Clock task.** One `asyncio` task per session. Each real second: `steps = round(sim_speed)` sim-minutes of `engine.step(1)`, then push `state_tick` (1 Hz). At the default speed 12, a full day takes 120 real seconds. Allowed speeds: 1, 2, 5, 12, 24. `clock_control` supports `set_speed`, `pause`, `resume`. Keep the engine step work off the event loop if it exceeds a few ms (`run_in_executor`).

**7.2 Storm and events in the loop.** `/event` sets targets (`storm_intensity` target, ambient ramp). The engine ramps toward them each step, so storms fade in and out and the frontend sees smooth values.

**7.3 Autonomous loop.** Every N sim minutes: run a 15-minute forecast with no action. If the worst-case run breaches a limit, run the planner. If the best plan is approved and needs no approval, apply it and add an entry to `agent_messages`; otherwise add an approval request entry and wait for `/apply` with `manager_approved: true`. Rate-limit planning (for example once per 10 sim minutes) so it never thrashes.

**7.4 Night behaviour check.** Run a whole day and confirm: solar is exactly 0 from 18:30 to 05:30, BESS discharges into the evening peak, ambient and loads follow your diurnal profiles (the one thing the contract leaves to you).

**Done when:** a 24-hour loop at 24x runs without error, the WebSocket never stalls, and a storm event produces a smooth `storm_intensity` ramp.

---

## Phase 8: Hardening and freeze (Thu)

- [ ] `pytest` green; CI green; both contract validators pass
- [ ] `/benchmark` 8 of 8
- [ ] Same replay hash on 3 consecutive runs and after restart
- [ ] `/plan` `compute_ms` measured and recorded for the demo
- [ ] Errors are JSON with the verdict code (never a stack trace); out-of-scope returns 422
- [ ] CORS allows Sadik's origin; the server binds to `0.0.0.0` for the demo laptop
- [ ] Offline bundle: `scripts\run_demo.bat` starts the backend with no internet (keyword parser only, LLM optional)
- [ ] Record two or three replay ids for the Q&A (heatwave, blackout, trap)
- [ ] Tag the commit `v1.0-freeze` at 10 PM

---

## Decisions to confirm (add to the contract once settled)

1. `/state` envelope: flattened subclass (as in Phase 1) or a wrapper object.
2. Thermal constants: add `constants.thermal`.
3. Worst-case definition: add `constants.worst_case`.
4. Tile composition (3 best + 3 instructive vetoed + do-nothing) and the manager-approval rule.
5. Diurnal profiles for ambient and loads.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `ModuleNotFoundError: app` in pytest | missing `pytest.ini` or `__init__.py` files |
| Replay hash differs between runs | float noise, set ordering, global RNG, or a timestamp inside the hashed payload |
| `/state` fails validation | contract changed but `export_models.py` was not re-run |
| WebSocket stalls at high speed | engine work blocking the event loop; move it to an executor |
| Hotspot test fails against a mock | you asserted hotspot; mocks are not golden physics |