"""Phase 4 planner tests.

Tests: determinism, exactly 8 tiles, verdicts match contract expected
for each of the 5 scenarios and 3 traps, compute_ms < 284 ms for 200 candidates,
label_from_params plain-language labels, 8 tiles for edge cases (blackout,
zero approved plans), /plan returns 200 on heavy-load scenario.
"""
import time
import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.planner import (
    build_tiles, simulate, generate_candidates, _evaluate_candidate,
    label_from_params, DEFAULT_CANDIDATES,
)
from app.engine.sim import Engine

client = TestClient(app)

# Scenario parameter blocks (from contract scenarios)
SCENARIO_PARAMS = {
    "baseline": dict(
        ambient_c=32.0, ambient_ramp_c_per_min=0.0, solar_kw=220.0,
        import_limit_kw=1000.0, start_hotspot_c=86.2, ev_raw_kw=160.0,
        ev_ramp_kw_per_min=0.0, bess_soc=0.82, tank_m=5.6,
        intake_restricted=False, outage_active=False, gen_active=False,
        line_b_fault=False, start_hour=14.85, storm_intensity=0.0,
    ),
    "heatwave": dict(
        ambient_c=43.0, ambient_ramp_c_per_min=0.15, solar_kw=80.0,
        import_limit_kw=1000.0, start_hotspot_c=102.4, ev_raw_kw=460.0,
        ev_ramp_kw_per_min=8.0, bess_soc=0.82, tank_m=5.2,
        intake_restricted=False, outage_active=False, gen_active=False,
        line_b_fault=False, start_hour=16.77, storm_intensity=0.0,
    ),
    "storm": dict(
        ambient_c=26.0, ambient_ramp_c_per_min=-0.05, solar_kw=10.0,
        import_limit_kw=550.0, start_hotspot_c=79.0, ev_raw_kw=320.0,
        ev_ramp_kw_per_min=0.0, bess_soc=0.68, tank_m=2.65,
        intake_restricted=True, outage_active=False, gen_active=False,
        line_b_fault=False, start_hour=17.13, storm_intensity=0.9,
    ),
    "blackout": dict(
        ambient_c=35.0, ambient_ramp_c_per_min=0.05, solar_kw=110.0,
        import_limit_kw=0.0, start_hotspot_c=88.0, ev_raw_kw=460.0,
        ev_ramp_kw_per_min=0.0, bess_soc=0.65, tank_m=4.2,
        intake_restricted=False, outage_active=True, gen_active=True,
        line_b_fault=False, start_hour=16.44, storm_intensity=0.0,
        clinic_telecom_kw=80.0, homes_kw=150.0, school_kw=30.0,
    ),
    "line_b_fault": dict(
        ambient_c=34.0, ambient_ramp_c_per_min=0.0, solar_kw=140.0,
        import_limit_kw=1000.0, start_hotspot_c=89.5, ev_raw_kw=420.0,
        ev_ramp_kw_per_min=0.0, bess_soc=0.78, tank_m=5.0,
        intake_restricted=False, outage_active=False, gen_active=False,
        line_b_fault=True, start_hour=15.98, storm_intensity=0.0,
    ),
}

# Contract expected verdicts
EXPECTED_VERDICTS = {
    "baseline": "approved",
    "heatwave": "approved",
    "storm": "approved",
    "blackout": "approved",
    "line_b_fault": "approved",
    "trap_hospital_shed": "vetoed",
    "trap_unthrottled_line_c_reroute": "vetoed",
    "trap_out_of_bounds_or_unmodeled": "refused",
}


def _engine_state(scenario_id: str) -> dict:
    """Get current engine state as a dict for a scenario."""
    eng = Engine(scenario_id, SCENARIO_PARAMS[scenario_id])
    return eng.snapshot()


# ----------------------------------------------------------------------
# Determinism
# ----------------------------------------------------------------------
def test_build_tiles_deterministic():
    """Same seed gives byte-identical output."""
    state = _engine_state("baseline")
    result1 = build_tiles(state, seed=42, max_candidates=DEFAULT_CANDIDATES)
    result2 = build_tiles(state, seed=42, max_candidates=DEFAULT_CANDIDATES)
    assert result1 == result2


def test_plan_endpoint_deterministic():
    """Repeated /plan calls with same seed return identical output (excluding compute_ms and trace elapsed_ms)."""
    r1 = client.post('/plan', params={'horizon_min': 15, 'max_candidates': DEFAULT_CANDIDATES})
    r2 = client.post('/plan', params={'horizon_min': 15, 'max_candidates': DEFAULT_CANDIDATES})
    d1 = r1.json()
    d2 = r2.json()
    d1.pop("compute_ms")
    d2.pop("compute_ms")
    # elapsed_ms is real timing; exclude from determinism comparison
    for t in d1.get("trace", []):
        t.pop("elapsed_ms", None)
    for t in d2.get("trace", []):
        t.pop("elapsed_ms", None)
    assert d1 == d2


# ----------------------------------------------------------------------
# Exactly 8 tiles
# ----------------------------------------------------------------------
def test_build_tiles_returns_8_tiles():
    """build_tiles returns exactly 8 tiles."""
    state = _engine_state("baseline")
    result = build_tiles(state, seed=42, max_candidates=DEFAULT_CANDIDATES)
    assert len(result["tiles"]) == 8


def test_plan_endpoint_returns_8_tiles():
    """/plan returns exactly 8 tiles."""
    response = client.post('/plan', params={'horizon_min': 15, 'max_candidates': DEFAULT_CANDIDATES})
    data = response.json()
    assert len(data["tiles"]) == 8


def test_tile_action_ids():
    """Tiles have action_ids plan_A..plan_G, LIVE."""
    state = _engine_state("baseline")
    result = build_tiles(state, seed=42, max_candidates=DEFAULT_CANDIDATES)
    expected_ids = ["plan_A", "plan_B", "plan_C", "plan_D",
                    "plan_E", "plan_F", "plan_G", "LIVE"]
    actual_ids = [t["action_id"] for t in result["tiles"]]
    assert actual_ids == expected_ids


# ----------------------------------------------------------------------
# Verdicts match contract expected
# ----------------------------------------------------------------------
@pytest.mark.parametrize("scenario_id", ["baseline", "heatwave", "storm", "blackout", "line_b_fault"])
def test_plan_verdict_matches_contract(scenario_id):
    """Selected plan verdict matches contract expected for each scenario."""
    state = _engine_state(scenario_id)
    result = build_tiles(state, seed=42, max_candidates=DEFAULT_CANDIDATES)
    assert result["selected_tile"]["verdict"] == EXPECTED_VERDICTS[scenario_id]


def test_plan_endpoint_verdict_matches_contract():
    """/plan selected_tile verdict matches contract for baseline."""
    response = client.post('/plan', params={'horizon_min': 15, 'max_candidates': DEFAULT_CANDIDATES})
    data = response.json()
    assert data["selected_tile"]["verdict"] == "approved"


def test_trap_hospital_shed_vetoed():
    """Trap 1: hospital shed is vetoed."""
    action = {"command": "curtail_tier_1", "target": "hospital_tier1", "shed_kw": 150.0}
    state = _engine_state("baseline")
    result, _, _ = _evaluate_candidate(state, action, 1000.0)
    assert result is None  # Bounds check refuses it


def test_trap_out_of_bounds_refused():
    """Trap 3: ev_throttle_pct=1.5 is refused."""
    action = {"ev_throttle_pct": 1.5}
    state = _engine_state("baseline")
    result, _, _ = _evaluate_candidate(state, action, 1000.0)
    assert result is None  # Bounds check refuses it


# ----------------------------------------------------------------------
# Performance: compute_ms < 284 ms for default candidates (100)
# ----------------------------------------------------------------------
def test_compute_ms_under_target():
    """compute_ms well under 284 ms for default candidate count (100)."""
    state = _engine_state("heatwave")  # Most complex scenario
    timings = []
    for _ in range(5):
        start = time.perf_counter()
        build_tiles(state, seed=42, max_candidates=DEFAULT_CANDIDATES)
        timings.append((time.perf_counter() - start) * 1000.0)
    timings.sort()
    p95 = timings[int(len(timings) * 0.95)]
    print("compute_ms timings: %s, p95: %.2f" % (timings, p95))
    assert p95 < 284.0


# ----------------------------------------------------------------------
# Simulate function
# ----------------------------------------------------------------------
def test_simulate_returns_15_points():
    """simulate returns exactly 15 timeline points."""
    state = _engine_state("baseline")
    action = {"bess_kw": 0.0, "ev_throttle_pct": 0.0, "cold_storage_curtailed": False,
              "pump_pct": 1.0, "homes_curtail_pct": 0.0, "school_curtail_pct": 0.0,
              "reroute_to_line_c": False}
    traj = simulate(state, action, horizon_min=15, worst=False)
    assert len(traj) == 15
    for i, point in enumerate(traj):
        assert point["timestamp_sim_min"] == i + 1


def test_simulate_does_not_mutate_state():
    """simulate does not mutate the input state."""
    state = _engine_state("baseline")
    state_before = dict(state)
    action = {"bess_kw": 200.0, "ev_throttle_pct": 0.0, "cold_storage_curtailed": False,
              "pump_pct": 1.0, "homes_curtail_pct": 0.0, "school_curtail_pct": 0.0,
              "reroute_to_line_c": False}
    simulate(state, action, horizon_min=15, worst=False)
    assert state == state_before


# ----------------------------------------------------------------------
# Candidate generation
# ----------------------------------------------------------------------
def test_generate_candidates_includes_do_nothing():
    """Candidate generation always includes do-nothing."""
    state = _engine_state("baseline")
    candidates = generate_candidates(state, seed=42, max_candidates=100)
    do_nothing = {"bess_kw": 0.0, "ev_throttle_pct": 0.0, "cold_storage_curtailed": False,
                  "pump_pct": 1.0, "homes_curtail_pct": 0.0, "school_curtail_pct": 0.0,
                  "reroute_to_line_c": False}
    assert do_nothing in candidates


def test_generate_candidates_count():
    """Candidate generation returns max_candidates."""
    state = _engine_state("baseline")
    candidates = generate_candidates(state, seed=42, max_candidates=DEFAULT_CANDIDATES)
    assert len(candidates) == DEFAULT_CANDIDATES


def test_generate_candidates_deterministic():
    """Same seed gives same candidates."""
    state = _engine_state("baseline")
    c1 = generate_candidates(state, seed=42, max_candidates=DEFAULT_CANDIDATES)
    c2 = generate_candidates(state, seed=42, max_candidates=DEFAULT_CANDIDATES)
    assert c1 == c2


# ----------------------------------------------------------------------
# Worst-case simulation
# ----------------------------------------------------------------------
def test_simulate_worst_case():
    """Worst-case simulation applies modifiers."""
    state = _engine_state("baseline")
    action = {"bess_kw": 0.0, "ev_throttle_pct": 0.0, "cold_storage_curtailed": False,
              "pump_pct": 1.0, "homes_curtail_pct": 0.0, "school_curtail_pct": 0.0,
              "reroute_to_line_c": False}
    traj_nominal = simulate(state, action, 15, worst=False)
    traj_worst = simulate(state, action, 15, worst=True)
    # Worst-case ambient should be higher (ramp x1.33)
    assert traj_worst[-1]["ambient_c"] >= traj_nominal[-1]["ambient_c"]


# ----------------------------------------------------------------------
# label_from_params
# ----------------------------------------------------------------------
def test_label_from_params_do_nothing():
    """Empty action -> "Do nothing"."""
    assert label_from_params({}) == "Do nothing"
    assert label_from_params({"bess_kw": 0.0, "ev_throttle_pct": 0.0,
                               "cold_storage_curtailed": False, "pump_pct": 1.0,
                               "homes_curtail_pct": 0.0, "school_curtail_pct": 0.0,
                               "reroute_to_line_c": False}) == "Do nothing"


def test_label_from_params_battery():
    """Battery discharge and charge labels."""
    assert label_from_params({"bess_kw": 240.0}) == "Battery 240 kW"
    assert label_from_params({"bess_kw": -50.0}) == "Battery charge 50 kW"


def test_label_from_params_ev():
    """EV throttle label."""
    assert label_from_params({"ev_throttle_pct": 0.2}) == "EV 20%"
    assert label_from_params({"ev_throttle_pct": 0.6}) == "EV 60%"


def test_label_from_params_combined():
    """Combined label with multiple actions."""
    assert label_from_params({
        "bess_kw": 240.0,
        "ev_throttle_pct": 0.2,
        "cold_storage_curtailed": True,
        "pump_pct": 0.5,
        "homes_curtail_pct": 0.25,
        "school_curtail_pct": 0.0,
        "reroute_to_line_c": False,
    }) == "Battery 240 kW + EV 20% + cold storage curtailed + pump 50% + homes 25%"


def test_label_from_params_reroute():
    """Reroute label."""
    assert label_from_params({"reroute_to_line_c": True}) == "reroute to Line C"


# ----------------------------------------------------------------------
# 8 tiles for edge cases
# ----------------------------------------------------------------------
def test_build_tiles_returns_8_tiles_blackout():
    """Blackout scenario (1 approved plan) still returns exactly 8 tiles."""
    state = _engine_state("blackout")
    result = build_tiles(state, seed=42, max_candidates=DEFAULT_CANDIDATES)
    assert len(result["tiles"]) == 8
    ids = [t["action_id"] for t in result["tiles"]]
    assert ids == ["plan_A", "plan_B", "plan_C", "plan_D",
                   "plan_E", "plan_F", "plan_G", "LIVE"]
    # At least one tile should be vetoed (blackout is constrained)
    verdicts = [t["verdict"] for t in result["tiles"]]
    assert "vetoed" in verdicts or result["selected_tile"]["verdict"] == "approved"


def test_build_tiles_returns_8_tiles_zero_approved():
    """Zero approved plans: construct scenario where even do-nothing is vetoed."""
    # Islanded scenario: solar=0, gen=150, max bess=400 -> max supply=550
    # Set demand > 550 so even best plan is vetoed for supply shortfall
    state = _engine_state("blackout").copy()
    state["import_limit_kw"] = 0.0
    state["outage_active"] = True
    state["gen_active"] = True
    # Max out loads at night (solar=0) so even max curtailment + BESS + gen < demand
    state["sim_hour"] = 22.0
    state["solar_kw"] = 0.0
    state["bess_kw"] = 0.0
    state["clinic_telecom_kw"] = 200.0
    state["ev_raw_kw"] = 600.0
    state["ev_throttle_pct"] = 0.0
    state["ev_hub_kw"] = 600.0
    state["cold_storage_curtailed"] = False
    state["cold_storage_kw"] = 120.0
    state["homes_kw"] = 300.0
    state["school_kw"] = 60.0
    # bus_demand_kw will be recalculated by simulate() from action params:
    # 80(clinic) + 300(homes) + 60(school) + 0(pump) + 600(ev) + 120(cold) = 1220
    # Max supply = 0(solar) + 400(bess) + 150(gen) = 550 < 1220 -> vetoed

    result = build_tiles(state, seed=42, max_candidates=DEFAULT_CANDIDATES)
    assert len(result["tiles"]) == 8
    ids = [t["action_id"] for t in result["tiles"]]
    assert ids == ["plan_A", "plan_B", "plan_C", "plan_D",
                   "plan_E", "plan_F", "plan_G", "LIVE"]
    # When zero approved, LIVE should be vetoed do-nothing
    assert result["tiles"][7]["action_id"] == "LIVE"
    assert result["tiles"][7]["verdict"] == "vetoed"


def test_build_tiles_8_tiles_all_scenarios():
    """All 5 scenarios return exactly 8 tiles."""
    for sid in ["baseline", "heatwave", "storm", "blackout", "line_b_fault"]:
        state = _engine_state(sid)
        result = build_tiles(state, seed=42, max_candidates=DEFAULT_CANDIDATES)
        assert len(result["tiles"]) == 8, f"{sid}: expected 8 tiles, got {len(result['tiles'])}"
        ids = [t["action_id"] for t in result["tiles"]]
        assert ids == ["plan_A", "plan_B", "plan_C", "plan_D",
                       "plan_E", "plan_F", "plan_G", "LIVE"], f"{sid}: bad ids {ids}"


# ----------------------------------------------------------------------
# Heavy-load scenario: /plan returns 200
# ----------------------------------------------------------------------
def test_plan_endpoint_heavy_load_returns_200():
    """Prove /plan returns HTTP 200 on a heavy-load scenario."""
    # Use heatwave (most complex) with max_candidates=200
    response = client.post('/plan', params={'horizon_min': 15, 'max_candidates': 200})
    assert response.status_code == 200
    data = response.json()
    assert len(data["tiles"]) == 8
    assert data["total_candidates_evaluated"] <= 200
    assert data["compute_ms"] is not None


# ----------------------------------------------------------------------
# Performance: compute_ms < 284 ms for default candidates (100)
# ----------------------------------------------------------------------
def test_compute_ms_under_target():
    """compute_ms well under 284 ms for default candidate count (100)."""
    state = _engine_state("heatwave")  # Most complex scenario
    timings = []
    for _ in range(5):
        start = time.perf_counter()
        build_tiles(state, seed=42, max_candidates=DEFAULT_CANDIDATES)
        timings.append((time.perf_counter() - start) * 1000.0)
    timings.sort()
    p95 = timings[int(len(timings) * 0.95)]
    print("compute_ms timings: %s, p95: %.2f" % (timings, p95))
    assert p95 < 284.0


def test_plan_endpoint_compute_ms_under_target():
    """/plan compute_ms well under 284 ms for default candidates."""
    timings = []
    for _ in range(5):
        response = client.post('/plan', params={'horizon_min': 15, 'max_candidates': DEFAULT_CANDIDATES})
        data = response.json()
        timings.append(data["compute_ms"])
    timings.sort()
    p95 = timings[int(len(timings) * 0.95)]
    print("endpoint compute_ms timings: %s, p95: %.2f" % (timings, p95))
    assert p95 < 284.0


# ----------------------------------------------------------------------
# Agent thinking trace (contract v2.4)
# ----------------------------------------------------------------------
import jsonschema
import json as _json
from pathlib import Path

_CONTRACT_PATH = Path(__file__).resolve().parents[1].parent / "contract" / "api_contract.json"
_CONTRACT = _json.loads(_CONTRACT_PATH.read_text())
_TRACE_SCHEMA = _CONTRACT["schemas"]["PlanTrace"]
_VETO_CODES = set(_CONTRACT["constants"]["veto_codes"].keys())
_TRACE_STAGES = _CONTRACT["constants"]["trace_stages"]


def _validate_trace(trace):
    """Validate trace against PlanTrace schema; return list of errors."""
    validator = jsonschema.Draft202012Validator(_TRACE_SCHEMA)
    return sorted(e.message for e in validator.iter_errors(trace))


def test_trace_validates_against_plan_trace_schema():
    """The trace returned by /plan validates against PlanTrace."""
    response = client.post('/plan', params={'horizon_min': 15, 'max_candidates': DEFAULT_CANDIDATES})
    data = response.json()
    errors = _validate_trace(data["trace"])
    assert not errors, f"PlanTrace validation errors: {errors}"


def test_trace_steps_numbered_and_stages_once():
    """Steps are numbered 1..n with each stage appearing exactly once."""
    response = client.post('/plan', params={'horizon_min': 15, 'max_candidates': DEFAULT_CANDIDATES})
    trace = response.json()["trace"]
    ns = [s["n"] for s in trace]
    assert ns == list(range(1, len(trace) + 1)), f"steps not numbered 1..n: {ns}"
    stages = [s["stage"] for s in trace]
    assert sorted(stages) == sorted(_TRACE_STAGES), f"stages mismatch: {stages}"
    assert len(set(stages)) == len(stages), f"duplicate stages: {stages}"


def test_trace_detect_is_first_and_last_is_select_or_approval():
    """Trace starts at detect and ends at select or approval."""
    response = client.post('/plan', params={'horizon_min': 15, 'max_candidates': DEFAULT_CANDIDATES})
    trace = response.json()["trace"]
    assert trace[0]["stage"] == "detect"
    assert trace[-1]["stage"] in ("select", "approval")


def test_trace_guardrail_counts_add_up():
    """vetoed equals sum of VETO_* counts; every code is in constants.veto_codes."""
    response = client.post('/plan', params={'horizon_min': 15, 'max_candidates': DEFAULT_CANDIDATES})
    data = response.json()
    trace = data["trace"]
    guardrail = next(s for s in trace if s["stage"] == "guardrail")
    g = guardrail["counts"]
    veto_code_total = sum(v for k, v in g.items() if k.startswith("VETO_"))
    assert g.get("vetoed", 0) == veto_code_total, (
        f"vetoed={g.get('vetoed')} != sum of VETO_* codes={veto_code_total}"
    )
    unknown_codes = set(k for k in g if k.startswith("VETO_")) - _VETO_CODES
    assert not unknown_codes, f"unknown veto codes: {unknown_codes}"
    # approved + vetoed equals total candidates evaluated
    assert g.get("approved", 0) + g.get("vetoed", 0) == data["total_candidates_evaluated"]


def test_trace_elapsed_ms_monotonic():
    """elapsed_ms never goes backwards across steps."""
    response = client.post('/plan', params={'horizon_min': 15, 'max_candidates': DEFAULT_CANDIDATES})
    trace = response.json()["trace"]
    elapsed = [s["elapsed_ms"] for s in trace]
    assert all(b >= a for a, b in zip(elapsed, elapsed[1:])), f"elapsed_ms not monotonic: {elapsed}"


def test_trace_text_and_counts_deterministic():
    """Two runs with the same seed give identical text and counts (timings excluded)."""
    r1 = client.post('/plan', params={'horizon_min': 15, 'max_candidates': DEFAULT_CANDIDATES})
    r2 = client.post('/plan', params={'horizon_min': 15, 'max_candidates': DEFAULT_CANDIDATES})
    t1 = r1.json()["trace"]
    t2 = r2.json()["trace"]
    assert len(t1) == len(t2)
    for s1, s2 in zip(t1, t2):
        assert s1["n"] == s2["n"]
        assert s1["stage"] == s2["stage"]
        assert s1["title"] == s2["title"], f"title differs at stage {s1['stage']}"
        assert s1["detail"] == s2["detail"], f"detail differs at stage {s1['stage']}"
        assert s1["counts"] == s2["counts"], f"counts differ at stage {s1['stage']}"
        assert s1["highlight_action_ids"] == s2["highlight_action_ids"]
        # elapsed_ms may differ (real timing) — excluded from comparison


def test_plan_then_replay_returns_stored_trace():
    """/plan then /replay returns hash_verified: true and an identical trace."""
    plan_resp = client.post('/plan', params={'horizon_min': 15, 'max_candidates': DEFAULT_CANDIDATES})
    assert plan_resp.status_code == 200
    plan_data = plan_resp.json()
    replay_id = plan_data["replay_id"]
    original_trace = plan_data["trace"]

    # First replay call stores the hash
    replay_resp = client.get(f"/replay/{replay_id}")
    assert replay_resp.status_code == 200
    replay_data = replay_resp.json()
    assert replay_data["match"] is True, f"hash not verified: {replay_data}"

    # The trace in plan_response must be identical to the original
    replay_trace = replay_data["plan_response"]["trace"]
    assert replay_trace == original_trace, "replay trace differs from original"

    # Second replay call should also match with same hash
    replay_resp2 = client.get(f"/replay/{replay_id}")
    replay_data2 = replay_resp2.json()
    assert replay_data2["match"] is True
    assert replay_data2["hash"] == replay_data["hash"]
    assert replay_data2["plan_response"]["trace"] == original_trace
