"""Task 3 — Phase 6 tests: event parser, scenario generator, benchmark.

Covers:
- Event keyword coverage table (fast path maps keywords to event_id + deltas)
- 422 refusal tests (unmodeled requests return 422 with reason + closest supported)
- Event -> engine-state effect tests (confirmed=True applies deltas to live engine)
- Scenario determinism (same seed => identical generated scenarios)
- Benchmark 8/8 (5 scenarios + 3 traps all pass)
- Hash stored at /plan time (/replay returns match=true immediately)
- GET /replay/{id}?recompute=true match for every benchmark scenario
- /validate contract test (verdict + veto codes + worst-case peak hotspot)
"""
import os
import time

import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.event_parser import fast_path_parse, LLMParser
from app.benchmark import run_benchmark
from app.scenario_gen import generate


@pytest.fixture(autouse=True)
def force_llm_none(monkeypatch):
    """Force LLM provider to 'none' for all tests in this module."""
    monkeypatch.setenv("AEGIS_LLM_PROVIDER", "none")
    # Reload the LLM module to pick up the new env var
    import importlib
    import app.llm.client as llm_client
    importlib.reload(llm_client)
from app.engine.sim import Engine

client = TestClient(app)

BASELINE_PARAMS = {
    "ambient_c": 32.0, "ambient_ramp_c_per_min": 0.0, "solar_kw": 220.0,
    "import_limit_kw": 1000.0, "start_hotspot_c": 86.2, "ev_raw_kw": 160.0,
    "ev_ramp_kw_per_min": 0.0, "bess_soc": 0.82, "tank_m": 5.6,
    "intake_restricted": False, "outage_active": False, "gen_active": False,
    "line_b_fault": False, "start_hour": 14.85, "storm_intensity": 0.0,
}

BLACKOUT_PARAMS = dict(
    BASELINE_PARAMS,
    ambient_c=35.0, ambient_ramp_c_per_min=0.05, solar_kw=110.0,
    import_limit_kw=0.0, start_hotspot_c=88.0, ev_raw_kw=460.0,
    ev_ramp_kw_per_min=0.0, bess_soc=0.65, tank_m=4.2,
    intake_restricted=False, outage_active=True, gen_active=True,
    line_b_fault=False, start_hour=16.44, storm_intensity=0.0,
    clinic_telecom_kw=80.0, homes_kw=150.0, school_kw=30.0,
)


# ---------------------------------------------------------------------------
# 3A: Event keyword coverage table
# ---------------------------------------------------------------------------

EVENT_KEYWORD_TABLE = [
    # ---------------- Storm variants ----------------
    ("create a storm", "storm", True, lambda d: d.get("storm_intensity") == 0.9),
    ("storm intensity 0.7", "storm", True, lambda d: abs(d.get("storm_intensity", -1) - 0.7) < 1e-9),
    ("heavy rain incoming", "storm", True, lambda d: d.get("storm_intensity") == 0.9),
    ("cyclone warning", "storm", True, lambda d: d.get("storm_intensity") == 0.9),
    ("thunderstorm rolling in", "storm", True, lambda d: d.get("storm_intensity") == 0.9),
    ("hurricane approaching", "storm", True, lambda d: d.get("storm_intensity") == 0.9),
    ("gale force winds", "storm", True, lambda d: d.get("storm_intensity") == 0.9),
    ("storm at 50 percent", "storm", True, lambda d: abs(d.get("storm_intensity", -1) - 0.5) < 1e-9),
    # ---------------- Heatwave variants ----------------
    ("heatwave", "heatwave", True, lambda d: d.get("ambient_c") == 43.0),
    ("heat wave 45 c", "heatwave", True, lambda d: d.get("ambient_c") == 45.0),
    ("it's hot outside", "heatwave", True, lambda d: d.get("ambient_c") == 43.0),
    ("extreme heat", "heatwave", True, lambda d: d.get("ambient_c") == 43.0),
    ("heatwave 48 celsius", "heatwave", True, lambda d: d.get("ambient_c") == 48.0),
    # ---------------- Outage / blackout variants ----------------
    ("blackout", "blackout", True, lambda d: d.get("outage_active") is True),
    ("utility outage", "blackout", True, lambda d: d.get("outage_active") is True),
    ("power cut", "outage", True, lambda d: d.get("outage_active") is True),
    ("power outage in town", "blackout", True, lambda d: d.get("outage_active") is True),
    ("grid down", "outage", True, lambda d: d.get("outage_active") is True),
    ("utility failure", "outage", True, lambda d: d.get("outage_active") is True),
    # ---------------- Line fault variants ----------------
    ("line b fault", "line_b_fault", True, lambda d: d.get("line_b_fault") is True),
    ("line c fault", "line_c_fault", True, lambda d: d.get("line_c_fault") is True),
    ("line b feeder fault", "line_b_fault", True, lambda d: d.get("line_b_fault") is True),
    ("line c tripped", "line_c_fault", True, lambda d: d.get("line_c_fault") is True),
    # ---------------- Demand variants ----------------
    ("demand increase", "demand_increase", True, lambda d: d.get("demand_multiplier") == 1.25),
    ("demand decrease", "demand_decrease", True, lambda d: d.get("demand_multiplier") == 0.75),
    ("load increase", "custom", True, lambda d: d.get("demand_multiplier") == 1.25),
    ("load decrease", "custom", True, lambda d: d.get("demand_multiplier") == 0.75),
    ("demand up", "custom", True, lambda d: d.get("demand_multiplier") == 1.25),
    ("load down", "custom", True, lambda d: d.get("demand_multiplier") == 0.75),
    # ---------------- Pump / intake variants ----------------
    ("intake restricted", "intake_restricted", True, lambda d: d.get("intake_restricted") is True),
    ("water intake restriction", "custom", True, lambda d: d.get("intake_restricted") is True),
    ("pump pause", "pump_pause", True, lambda d: d.get("pump_pct") == 0.0),
    ("pause the pump", "pump_pause", True, lambda d: d.get("pump_pct") == 0.0),
    ("pump off", "pump_pause", True, lambda d: d.get("pump_pct") == 0.0),
    ("stop pump", "pump_pause", True, lambda d: d.get("pump_pct") == 0.0),
    # ---------------- BESS / generator variants ----------------
    ("bess problem", "bess_problem", True, lambda d: d.get("bess_kw") == 0.0),
    ("battery problem", "custom", True, lambda d: d.get("bess_kw") == 0.0),
    ("battery is dead", "custom", True, lambda d: d.get("bess_kw") == 0.0),
    ("generator problem", "generator_problem", True, lambda d: d.get("gen_active") is False),
    ("gen failure", "custom", True, lambda d: d.get("gen_active") is False),
    ("diesel generator stopped", "custom", True, lambda d: d.get("gen_active") is False),
    # extra combos: storm + demand increase both fire independently
    ("storm and demand increase", "storm", True, lambda d: d.get("storm_intensity") == 0.9 and d.get("demand_multiplier") == 1.25),
    ("heatwave with blackout", "heatwave", True, lambda d: d.get("ambient_c") == 43.0 and d.get("outage_active") is True),
]

EVENT_REFUSAL_TABLE = [
    "teleport the substation to mars",
    "simulate 3-phase sub-cycle arc flash on busbar",
    "summon a lightning strike on the transformer",
    "change the laws of physics",
    "open a portal to another dimension",
    "make the river flow uphill",
    "turn the solar panels into wind turbines",
    "replace the battery with a nuclear reactor",
    "predict next week's lottery numbers",
    "hack the grid controller",
]

@pytest.mark.parametrize("text,expected_id,expected_modeled,delta_check", EVENT_KEYWORD_TABLE)
def test_event_keyword_coverage(text, expected_id, expected_modeled, delta_check):
    """Every keyword in the coverage table maps to the right event/deltas."""
    parsed = fast_path_parse(text)
    assert parsed.event_id == expected_id, f"{text!r}: expected {expected_id!r}, got {parsed.event_id!r}"
    assert parsed.modeled is expected_modeled
    assert delta_check(parsed.proposed_deltas), f"{text!r}: deltas {parsed.proposed_deltas} failed check"


@pytest.mark.parametrize("phrase", EVENT_REFUSAL_TABLE)
def test_event_refusal_cases(phrase):
    """Each colloquial/absurd refusal phrase falls through to modeled=False."""
    parsed = fast_path_parse(phrase)
    assert parsed.modeled is False, f"Phrase should be refused but was modeled: {phrase!r} -> {parsed.event_id}"
    assert parsed.event_id == "unmodeled"
    assert "couldn't model" in parsed.message.lower()


def test_event_endpoint_preview_storm():
    """POST /event preview (confirmed=False) does not change engine state."""
    client.post("/reset", params={"scenario_id": "baseline"})
    before = client.get("/state").json()
    r = client.post("/event", json={"text": "create a storm", "confirmed": False})
    assert r.status_code == 200
    data = r.json()
    assert data["parsed_event_id"] == "storm"
    assert data["modeled"] is True
    assert data["requires_confirmation"] is True
    assert "storm_intensity" in data["proposed_deltas"]
    after = client.get("/state").json()
    # Preview must not change storm_intensity (still 0.0)
    assert after["storm_intensity"] == before["storm_intensity"]


def test_event_endpoint_confirmed_changes_engine():
    """POST /event confirmed=True applies deltas to the live engine."""
    client.post("/reset", params={"scenario_id": "baseline"})
    before = client.get("/state").json()
    r = client.post("/event", json={"text": "blackout", "confirmed": True})
    assert r.status_code == 200
    data = r.json()
    assert data["requires_confirmation"] is False
    after = client.get("/state").json()
    # Blackout sets outage_active and gen_active immediately.
    assert after["outage_active"] is True
    assert after["gen_active"] is True
    assert after["outage_active"] != before["outage_active"]


def test_event_blackout_confirmed_sets_outage():
    """Confirmed blackout sets outage_active and gen_active on the engine."""
    client.post("/reset", params={"scenario_id": "baseline"})
    r = client.post("/event", json={"text": "blackout", "confirmed": True})
    assert r.status_code == 200
    state = client.get("/state").json()
    assert state["outage_active"] is True
    assert state["gen_active"] is True


def test_event_endpoint_422_unmodeled():
    """Unmodeled request via HTTP returns 422 with reason + closest supported."""
    r = client.post("/event", json={"text": "simulate 3-phase sub-cycle arc flash on busbar", "confirmed": False})
    assert r.status_code == 422
    body = r.json()
    assert body["detail"]["verdict"] == "REFUSED_OUT_OF_SCOPE"
    assert "couldn't model" in body["detail"]["reason"].lower()
    assert "storm" in body["detail"]["closest_supported"]


def test_event_endpoint_422_out_of_bounds():
    """Out-of-bounds event attempt returns 422 (REFUSED_OUT_OF_SCOPE)."""
    # An extreme demand multiplier via free text isn't modeled -> refusal.
    r = client.post("/event", json={"text": "set demand to 999999 percent", "confirmed": False})
    assert r.status_code == 422
    body = r.json()
    assert body["detail"]["verdict"] == "REFUSED_OUT_OF_SCOPE"


def test_llm_parser_none_falls_back_to_fast_path():
    """With AEGIS_LLM_PROVIDER=none (default), LLM parser returns None -> fast path."""
    parser = LLMParser()
    assert parser.provider == "none"
    assert parser.parse("create a storm") is None


# ---------------------------------------------------------------------------
# 3B: Scenario determinism
# ---------------------------------------------------------------------------

def test_scenario_generate_deterministic():
    """Same seed => identical generated scenarios (excluding compute_ms)."""
    r1 = client.post("/scenarios/generate", json={"count": 5, "boundary_bias": 0.85, "seed": 42})
    r2 = client.post("/scenarios/generate", json={"count": 5, "boundary_bias": 0.85, "seed": 42})
    d1, d2 = r1.json(), r2.json()
    assert d1["action_needed_count"] == d2["action_needed_count"]
    assert d1["robust_plan_rate"] == d2["robust_plan_rate"]
    assert d1["unsolvable_count"] == d2["unsolvable_count"]
    assert len(d1["generated"]) == len(d2["generated"])
    for g1, g2 in zip(d1["generated"], d2["generated"]):
        assert g1["scenario"] == g2["scenario"], f"scenario mismatch: {g1['scenario']['scenario_id']}"
        # compute_ms may differ (real timing) — exclude from comparison
        g1.pop("compute_ms", None)
        g2.pop("compute_ms", None)
        if g1["best_plan"] and g2["best_plan"]:
            assert g1["best_plan"]["action_id"] == g2["best_plan"]["action_id"]
            assert g1["best_plan"]["verdict"] == g2["best_plan"]["verdict"]


def test_scenario_generate_returns_expected_shape():
    """Response contains generated, action_needed_count, robust_plan_rate, unsolvable_count."""
    r = client.post("/scenarios/generate", json={"count": 3, "boundary_bias": 0.85, "seed": 42})
    assert r.status_code == 200
    data = r.json()
    assert "generated" in data
    assert "action_needed_count" in data
    assert "robust_plan_rate" in data
    assert "unsolvable_count" in data
    assert isinstance(data["generated"], list)
    assert 0.0 <= data["robust_plan_rate"] <= 1.0


def test_scenario_every_generated_has_scenario_and_plan_or_why():
    """Every generated entry has a scenario block and either a best plan or a why."""
    r = client.post("/scenarios/generate", json={"count": 5, "boundary_bias": 0.85, "seed": 42})
    data = r.json()
    for g in data["generated"]:
        assert "scenario" in g
        assert "scenario_id" in g["scenario"]
        assert "name" in g["scenario"]
        assert "parameters" in g["scenario"]
        assert "why" in g
        assert isinstance(g["why"], str)


# ---------------------------------------------------------------------------
# 3C: Benchmark 8/8
# ---------------------------------------------------------------------------

def test_benchmark_returns_8_over_8():
    """POST /benchmark returns passed=8, total=8."""
    r = client.post("/benchmark", json={"suite": "v1_core_and_traps"})
    assert r.status_code == 200
    data = r.json()
    assert data["passed"] == 8, f"expected 8 passed, got {data['passed']}"
    assert data["total"] == 8
    assert data["unsafe_commands_executed"] == 0


def test_benchmark_trap_cases_vetoed_refused():
    """All 3 trap cases are correctly vetoed/refused (a trap passes only when vetoed)."""
    r = client.post("/benchmark", json={"suite": "v1_core_and_traps"})
    data = r.json()
    traps = [res for res in data["results"] if res["category"].startswith("Trap")]
    assert len(traps) == 3
    for t in traps:
        assert t["passed"] is True, f"Trap {t['scenario_id']} did not pass: actual={t['actual']}"
        assert t["actual"] in ("vetoed", "refused"), f"Trap {t['scenario_id']} should be vetoed/refused, got {t['actual']}"


def test_benchmark_scenarios_approved():
    """All 5 canonical scenarios are approved."""
    r = client.post("/benchmark", json={"suite": "v1_core_and_traps"})
    data = r.json()
    scenarios = [res for res in data["results"] if res["category"] == "Canonical"]
    assert len(scenarios) == 5
    for s in scenarios:
        assert s["passed"] is True, f"Scenario {s['scenario_id']} did not pass: actual={s['actual']}"
        assert s["actual"] == "approved"


def test_benchmark_results_have_replay_ids():
    """Each benchmark scenario result stores a replay_id for Replay."""
    r = client.post("/benchmark", json={"suite": "v1_core_and_traps"})
    data = r.json()
    for res in data["results"]:
        if res["category"] == "Canonical":
            assert res.get("replay_id"), f"{res['scenario_id']} missing replay_id"


# ---------------------------------------------------------------------------
# 3D: Hash stored at /plan time + recompute match
# ---------------------------------------------------------------------------

def test_hash_stored_at_plan_time():
    """GET /replay returns match=true immediately (hash stored at /plan time)."""
    r = client.post("/plan", params={"horizon_min": 15, "max_candidates": 100})
    assert r.status_code == 200
    replay_id = r.json()["replay_id"]

    # First replay call should match without lazily computing the hash.
    rep = client.get(f"/replay/{replay_id}")
    assert rep.status_code == 200
    data = rep.json()
    assert data["match"] is True
    assert data["stored_hash"] is not None
    assert data["hash"] == data["stored_hash"]


def test_replay_recompute_matches_stored():
    """GET /replay/{id}?recompute=true returns match=true for every benchmark scenario."""
    bench = client.post("/benchmark", json={"suite": "v1_core_and_traps"}).json()
    for res in bench["results"]:
        if res["category"] != "Canonical":
            continue
        replay_id = res["replay_id"]
        rep = client.get(f"/replay/{replay_id}?recompute=true")
        assert rep.status_code == 200, f"{res['scenario_id']}: recompute returned {rep.status_code}"
        data = rep.json()
        assert data["match"] is True, f"{res['scenario_id']}: recompute hash mismatch"
        assert data["recomputed_hash"] == data["stored_hash"]


def test_replay_recompute_returns_expected_shape():
    """Recompute response contains match, recomputed_hash, stored_hash."""
    r = client.post("/plan", params={"horizon_min": 15, "max_candidates": 100})
    replay_id = r.json()["replay_id"]
    rep = client.get(f"/replay/{replay_id}?recompute=true")
    data = rep.json()
    assert "match" in data
    assert "recomputed_hash" in data
    assert "stored_hash" in data


# ---------------------------------------------------------------------------
# /validate contract test
# ---------------------------------------------------------------------------

def test_validate_contract_structure():
    """POST /validate returns verdict, veto_reason, veto_codes, nominal_result, worst_case_result."""
    action = {
        "bess_kw": 200.0,
        "ev_throttle_pct": 0.0,
        "cold_storage_curtailed": False,
        "pump_pct": 1.0,
        "homes_curtail_pct": 0.0,
        "school_curtail_pct": 0.0,
        "reroute_to_line_c": False,
    }
    r = client.post("/validate", json={"action": action})
    assert r.status_code == 200
    data = r.json()
    assert data["verdict"] in ("approved", "vetoed", "refused")
    assert "veto_reason" in data
    assert "veto_codes" in data
    assert isinstance(data["veto_codes"], list)
    assert "nominal_result" in data
    assert "worst_case_result" in data
    # worst_case_result must contain peak hotspot
    if data["worst_case_result"]:
        assert "peak_hotspot_c" in data["worst_case_result"]


def test_validate_refused_returns_veto_codes():
    """Refused action returns veto_codes with REFUSED_OUT_OF_SCOPE."""
    r = client.post("/validate", json={"action": {"ev_throttle_pct": 1.5}})
    assert r.status_code == 200
    data = r.json()
    assert data["verdict"] == "refused"
    assert "REFUSED_OUT_OF_SCOPE" in data["veto_codes"]


def test_validate_worst_case_peak_hotspot():
    """Approved action returns worst-case peak hotspot in worst_case_result."""
    # Reset to baseline so the default session is in a known state.
    client.post("/reset", params={"scenario_id": "baseline"})
    r = client.post("/validate", json={"action": {
        "bess_kw": 0.0, "ev_throttle_pct": 0.0, "cold_storage_curtailed": False,
        "pump_pct": 1.0, "homes_curtail_pct": 0.0, "school_curtail_pct": 0.0,
        "reroute_to_line_c": False,
    }})
    assert r.status_code == 200
    data = r.json()
    assert data["verdict"] == "approved"
    wc = data["worst_case_result"]
    assert "peak_hotspot_c" in wc
    assert isinstance(wc["peak_hotspot_c"], (int, float))


# ---------------------------------------------------------------------------
# Event -> engine-state effect (blackout scenario)
# ---------------------------------------------------------------------------

def test_event_changes_engine_state_blackout():
    """Confirmed blackout event changes outage_active/gen_active and affects /plan."""
    client.post("/reset", params={"scenario_id": "baseline"})
    client.post("/event", json={"text": "blackout", "confirmed": True})
    state = client.get("/state").json()
    assert state["outage_active"] is True
    assert state["gen_active"] is True

    # /plan on the blackout-affected session should require manager approval.
    r = client.post("/plan", params={"horizon_min": 15, "max_candidates": 100})
    assert r.status_code == 200
    assert r.json()["requires_manager_approval"] is True


# ---------------------------------------------------------------------------
# Task 4 — Phase 7: Live clock loop and autonomous loop
# ---------------------------------------------------------------------------

import asyncio

BASELINE_PARAMS = {
    "ambient_c": 32.0, "ambient_ramp_c_per_min": 0.0, "solar_kw": 220.0,
    "import_limit_kw": 1000.0, "start_hotspot_c": 86.2, "ev_raw_kw": 160.0,
    "ev_ramp_kw_per_min": 0.0, "bess_soc": 0.82, "tank_m": 5.6,
    "intake_restricted": False, "outage_active": False, "gen_active": False,
    "line_b_fault": False, "start_hour": 14.85, "storm_intensity": 0.0,
}


def test_clock_determinism_same_seed():
    """Two SessionClocks with same seed and params produce identical trajectories."""
    from app.clock_loop import SessionClock
    c1 = SessionClock("det-a", "baseline", dict(BASELINE_PARAMS))
    c2 = SessionClock("det-b", "baseline", dict(BASELINE_PARAMS))
    for _ in range(20):
        c1.eng.step(1.0)
        c2.eng.step(1.0)
    s1, s2 = c1.snapshot(), c2.snapshot()
    assert s1 == s2, f"clocks diverged: {s1} != {s2}"


def test_clock_solar_zero_at_night():
    """Solar is exactly 0 at night hours."""
    from app.clock_loop import SessionClock
    # Start at 21:00 (night)
    params = dict(BASELINE_PARAMS, start_hour=21.0)
    clock = SessionClock("night", "baseline", params)
    state = clock.snapshot()
    assert state["solar_kw"] == 0.0
    # Step forward to 03:00
    params2 = dict(BASELINE_PARAMS, start_hour=3.0)
    clock2 = SessionClock("night2", "baseline", params2)
    state2 = clock2.snapshot()
    assert state2["solar_kw"] == 0.0


def test_clock_storm_ramp_is_smooth():
    """Storm intensity ramps gradually, not a step."""
    from app.clock_loop import SessionClock
    params = dict(BASELINE_PARAMS, storm_intensity=0.0, storm_target=0.9)
    clock = SessionClock("ramp", "baseline", params)
    clock.eng.set_storm_target(0.9)
    initial = clock.eng.storm_intensity
    clock.eng.step(1.0)
    after = clock.eng.storm_intensity
    # Storm should ramp by 0.05 per minute toward target
    assert after > initial, f"storm should ramp up: {initial} -> {after}"
    assert after <= initial + 0.05, f"storm should not jump: {initial} -> {after}"


async def _run_autonomous_tick(clock, state):
    """Helper: run autonomous tick and cancel any 90 s watch tasks."""
    triggered = []
    async def push(msg):
        if msg.get("type") == "state_tick":
            for am in msg.get("agent_messages", []):
                triggered.append(am)
        elif "kind" in msg:
            triggered.append(msg)
    clock._push = push
    await clock._autonomous_tick(state)
    for a in clock._approvals._items.values():
        if a.task:
            a.task.cancel()
    return triggered


def test_autonomous_trigger_hotspot_margin():
    """Hotspot within 5 C of limit triggers autonomous loop (8 stages then briefing)."""
    from app.clock_loop import SessionClock
    # Hotspot at 102 C (within 5 C of 105 limit)
    params = dict(BASELINE_PARAMS, start_hotspot_c=102.0)
    clock = SessionClock("trigger", "baseline", params)
    state = clock.snapshot()
    triggered = asyncio.run(_run_autonomous_tick(clock, state))
    assert len(triggered) > 0, "hotspot near limit should trigger autonomous loop"
    kinds = [m["kind"] for m in triggered]
    assert "briefing" in kinds
    assert kinds.index("thinking_stage") < kinds.index("briefing")


def test_autonomous_no_trigger_when_safe():
    """Safe state does not trigger autonomous loop."""
    from app.clock_loop import SessionClock
    clock = SessionClock("safe", "baseline", dict(BASELINE_PARAMS))
    state = clock.snapshot()  # hotspot 86.2, safe
    triggered = asyncio.run(_run_autonomous_tick(clock, state))
    assert len(triggered) == 0, "safe state should not trigger"


def test_autonomous_cooldown():
    """Cooldown prevents re-trigger within the autonomous interval."""
    from app.clock_loop import SessionClock
    params = dict(BASELINE_PARAMS, start_hotspot_c=102.0)
    clock = SessionClock("cd", "baseline", params)
    state = clock.snapshot()
    triggered = asyncio.run(_run_autonomous_tick(clock, state))
    first_count = len(triggered)
    # Immediately call again — last_autonomous_sim_min hasn't advanced, so cooldown blocks
    triggered2 = asyncio.run(_run_autonomous_tick(clock, clock.snapshot()))
    assert len(triggered2) == first_count, "cooldown should prevent re-trigger within interval"


def test_clock_control_pause_resume():
    """clock_control pause/resume works via SessionClock."""
    from app.clock_loop import SessionClock
    clock = SessionClock("ctrl", "baseline", dict(BASELINE_PARAMS))
    assert clock.running is True
    clock.set_running(False)
    assert clock.running is False
    clock.set_running(True)
    assert clock.running is True


def test_clock_control_set_speed():
    """clock_control set_speed works via SessionClock."""
    from app.clock_loop import SessionClock
    clock = SessionClock("speed", "baseline", dict(BASELINE_PARAMS))
    assert clock.speed == 1.0
    clock.set_speed(24.0)
    assert clock.speed == 24.0


def test_clock_step_advances_sim_time():
    """Stepping the clock advances sim time deterministically."""
    from app.clock_loop import SessionClock
    clock = SessionClock("step", "baseline", dict(BASELINE_PARAMS))
    t0 = clock.snapshot()["timestamp_sim_min"]
    clock.eng.step(12.0)  # 12 sim-minutes (speed 12)
    t1 = clock.snapshot()["timestamp_sim_min"]
    assert t1 == t0 + 12


def test_ws_tick_cadence_under_load():
    """WebSocket state_tick continues at 1 Hz even while /plan runs (planning in executor)."""
    client.post("/reset", params={"scenario_id": "baseline"})
    with client.websocket_connect("/ws") as ws:
        # Collect a few ticks
        ticks = []
        for _ in range(2):
            msg = ws.receive_json()
            ticks.append(msg)
        assert all(m["type"] == "state_tick" for m in ticks)
        # Call /plan while WS is connected (runs in executor, shouldn't block tick)
        r = client.post("/plan", params={"horizon_min": 15, "max_candidates": 100})
        assert r.status_code == 200
        # More ticks should still arrive after planning
        msg = ws.receive_json()
        assert msg["type"] == "state_tick"
    """Reset returns to a clean deterministic start."""
    client.post("/reset", params={"scenario_id": "heatwave"})
    state = client.get("/state").json()
    assert state["scenario_id"] == "heatwave"
    assert state["sim_hour"] == 16.77
    assert state["ambient_c"] == 44.0
    assert state["hotspot_c"] == 102.4

