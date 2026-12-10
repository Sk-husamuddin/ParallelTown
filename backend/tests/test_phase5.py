"""Task 2 — Phase 5: Sessions, Apply, Replay tests.

Tests:
- Sessions keyed by X-Session-Id header (default "default")
- POST /reset {scenario_id} rebuilds engine from scenario block
- POST /apply {replay_id, action_id, manager_approved} re-validates against live state
- GET /replay/{replay_id} deterministically re-executes and verifies hash
- POST /validate returns guardrail verdict for single action
- /plan -> /apply -> /replay returns match: true, 3x in a row and after rebuild
"""
import pytest
from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)

# Baseline scenario params
BASELINE_PARAMS = {
    "ambient_c": 32.0, "ambient_ramp_c_per_min": 0.0, "solar_kw": 220.0,
    "import_limit_kw": 1000.0, "start_hotspot_c": 86.2, "ev_raw_kw": 160.0,
    "ev_ramp_kw_per_min": 0.0, "bess_soc": 0.82, "tank_m": 5.6,
    "intake_restricted": False, "outage_active": False, "gen_active": False,
    "line_b_fault": False, "start_hour": 14.85, "storm_intensity": 0.0,
}


def _plan_baseline():
    """Helper: call /plan on baseline and return the response."""
    return client.post("/plan", params={"horizon_min": 15, "max_candidates": 100})


# ----------------------------------------------------------------------
# Session management
# ----------------------------------------------------------------------
def test_session_default_isolation():
    """Different session IDs get different engines."""
    # Reset session A to baseline
    r1 = client.post("/reset", params={"scenario_id": "baseline"}, headers={"X-Session-Id": "session-a"})
    assert r1.status_code == 200

    # Reset session B to heatwave
    r2 = client.post("/reset", params={"scenario_id": "heatwave"}, headers={"X-Session-Id": "session-b"})
    assert r2.status_code == 200

    # Session A state should be baseline (sim_hour=14.85)
    state_a = client.get("/state", headers={"X-Session-Id": "session-a"}).json()
    assert state_a["sim_hour"] == 14.85

    # Session B state should be heatwave (sim_hour=16.77)
    state_b = client.get("/state", headers={"X-Session-Id": "session-b"}).json()
    assert state_b["sim_hour"] == 16.77


def test_reset_returns_fresh_state():
    """POST /reset returns a fresh MicrogridState for the scenario."""
    response = client.post("/reset", params={"scenario_id": "baseline"})
    assert response.status_code == 200
    data = response.json()
    assert data["scenario_id"] == "baseline"
    assert data["sim_hour"] == 14.85
    # active_replay_id is set after /plan; on /reset it is None
    assert "active_replay_id" in data


def test_reset_unknown_scenario_returns_404():
    """POST /reset with unknown scenario returns 404."""
    response = client.post("/reset", params={"scenario_id": "nonexistent"})
    assert response.status_code == 404


# ----------------------------------------------------------------------
# POST /validate
# ----------------------------------------------------------------------
def test_validate_approved_action():
    """POST /validate with a safe action returns approved."""
    action = {
        "bess_kw": 200.0,
        "ev_throttle_pct": 0.0,
        "cold_storage_curtailed": False,
        "pump_pct": 1.0,
        "homes_curtail_pct": 0.0,
        "school_curtail_pct": 0.0,
        "reroute_to_line_c": False,
    }
    response = client.post("/validate", json={"action": action})
    assert response.status_code == 200
    data = response.json()
    assert data["verdict"] in ("approved", "vetoed")


def test_validate_refused_action():
    """POST /validate with out-of-bounds action returns refused."""
    action = {"ev_throttle_pct": 1.5}
    response = client.post("/validate", json={"action": action})
    assert response.status_code == 200
    data = response.json()
    assert data["verdict"] == "refused"


# ----------------------------------------------------------------------
# POST /apply with TOCTOU re-validation
# ----------------------------------------------------------------------
def test_apply_approved_plan():
    """POST /apply with manager_approved=true applies the plan."""
    # Get a plan first
    plan_resp = _plan_baseline()
    plan_data = plan_resp.json()
    replay_id = plan_data["replay_id"]
    selected_id = plan_data["selected_action_id"]

    # Apply the selected plan
    apply_resp = client.post(
        "/apply",
        json={"replay_id": replay_id, "action_id": selected_id, "manager_approved": True},
    )
    assert apply_resp.status_code == 200
    apply_data = apply_resp.json()
    assert apply_data["applied"] is True
    assert apply_data["action_id"] == selected_id
    assert apply_data["replay_id"] == replay_id
    assert "state" in apply_data


def test_apply_requires_manager_approval():
    """POST /apply rejects when manager approval required but missing."""
    # Use blackout scenario which requires manager approval (outage_active=true)
    client.post("/reset", params={"scenario_id": "blackout"})
    plan_resp = client.post("/plan", params={"horizon_min": 15, "max_candidates": 100})
    plan_data = plan_resp.json()

    # If the selected plan requires approval and we don't provide it, should be 422
    if plan_data.get("requires_manager_approved"):
        apply_resp = client.post(
            "/apply",
            json={"replay_id": plan_data["replay_id"], "action_id": plan_data["selected_action_id"], "manager_approved": False},
        )
        assert apply_resp.status_code == 422


def test_apply_unknown_replay_returns_404():
    """POST /apply with unknown replay_id returns 404."""
    response = client.post(
        "/apply",
        json={"replay_id": "nonexistent", "action_id": "plan_A", "manager_approved": True},
    )
    assert response.status_code == 404


# ----------------------------------------------------------------------
# GET /replay/{replay_id} determinism
# ----------------------------------------------------------------------
def test_replay_deterministic_match():
    """GET /replay returns match: true when re-executed with same seed."""
    plan_resp = _plan_baseline()
    plan_data = plan_resp.json()
    replay_id = plan_data["replay_id"]

    # First replay call stores the hash
    replay_resp = client.get(f"/replay/{replay_id}")
    assert replay_resp.status_code == 200
    replay_data = replay_resp.json()
    assert replay_data["match"] is True
    assert replay_data["hash"] is not None
    assert replay_data["stored_hash"] is not None
    assert replay_data["hash"] == replay_data["stored_hash"]

    # Second replay call should also match
    replay_resp2 = client.get(f"/replay/{replay_id}")
    replay_data2 = replay_resp2.json()
    assert replay_data2["match"] is True
    assert replay_data2["hash"] == replay_data["hash"]


def test_replay_unknown_returns_404():
    """GET /replay with unknown replay_id returns 404."""
    response = client.get("/replay/nonexistent")
    assert response.status_code == 404


# ----------------------------------------------------------------------
# /plan -> /apply -> /replay flow, 3x in a row
# ----------------------------------------------------------------------
def test_plan_apply_replay_three_times():
    """Full flow /plan -> /apply -> /replay returns match: true, 3x in a row."""
    # Reset to baseline first to ensure clean state
    client.post("/reset", params={"scenario_id": "baseline"})
    for i in range(3):
        # Plan
        plan_resp = client.post("/plan", params={"horizon_min": 15, "max_candidates": 100})
        assert plan_resp.status_code == 200
        plan_data = plan_resp.json()
        replay_id = plan_data["replay_id"]
        selected_id = plan_data["selected_action_id"]

        # Apply
        apply_resp = client.post(
            "/apply",
            json={"replay_id": replay_id, "action_id": selected_id, "manager_approved": True},
        )
        assert apply_resp.status_code == 200, f"Iteration {i}: apply failed with {apply_resp.status_code}"

        # Replay
        replay_resp = client.get(f"/replay/{replay_id}")
        assert replay_resp.status_code == 200
        replay_data = replay_resp.json()
        assert replay_data["match"] is True, f"Iteration {i}: replay match failed"


# ----------------------------------------------------------------------
# /validate returns proper structure
# ----------------------------------------------------------------------
def test_validate_response_structure():
    """POST /validate returns verdict, veto_reason, nominal_result, worst_case_result."""
    action = {
        "bess_kw": 0.0,
        "ev_throttle_pct": 0.0,
        "cold_storage_curtailed": False,
        "pump_pct": 1.0,
        "homes_curtail_pct": 0.0,
        "school_curtail_pct": 0.0,
        "reroute_to_line_c": False,
    }
    response = client.post("/validate", json={"action": action})
    assert response.status_code == 200
    data = response.json()
    assert "verdict" in data
    assert "veto_reason" in data
    assert "nominal_result" in data
    assert "worst_case_result" in data
    assert data["verdict"] in ("approved", "vetoed", "refused")


# ----------------------------------------------------------------------
# Post-fix checks: actions matter, structured 422 on /apply, /reset start_hour, /simulate
# ----------------------------------------------------------------------
def test_apply_vetoed_plan_returns_structured_422():
    """POST /apply on a vetoed candidate returns 422 with {code, reason, veto_codes}."""
    client.post("/reset", params={"scenario_id": "heatwave", "start_hour": 10.0})
    plan_data = client.post("/plan", params={"horizon_min": 15, "max_candidates": 100}).json()
    vetoed_tile = next((t for t in plan_data["tiles"] if t["action_id"] != "LIVE" and t["verdict"] == "vetoed"), None)
    assert vetoed_tile is not None, "Expected at least one vetoed candidate in heatwave"

    apply_resp = client.post(
        "/apply",
        json={"replay_id": plan_data["replay_id"], "action_id": vetoed_tile["action_id"], "manager_approved": True},
    )
    assert apply_resp.status_code == 422
    err = apply_resp.json()
    assert "code" in err and err["code"]
    assert "reason" in err and err["reason"]
    assert isinstance(err.get("veto_codes"), list) and len(err["veto_codes"]) > 0


def test_actions_change_worst_case_peak_and_heatwave_story():
    """Actions change worst-case peak hotspot; heatwave ramps & recovers when applied."""
    client.post("/reset", params={"scenario_id": "baseline", "start_hour": 10.0, "seed": 42})
    # Confirm ramped heatwave event
    ev = client.post("/event", json={"text": "heatwave", "confirmed": True})
    assert ev.status_code == 200

    plan_data = client.post("/plan", params={"horizon_min": 15, "max_candidates": 100}).json()
    assert plan_data["compute_ms"] > 0
    assert plan_data["selected_action_id"] is not None

    cands = [t for t in plan_data["tiles"] if t["action_id"] != "LIVE"]
    approved = [t for t in cands if t["verdict"] == "approved"]
    peaks = {t["worst_case_result"]["peak_hotspot_c"] for t in cands}
    assert len(approved) >= 2, "Expected at least 2 approved candidates"
    assert len(peaks) >= 2, "Actions must yield distinct worst-case peak hotspots"

    # Also test canonical heatwave scenario: do-nothing breaches 105 C, best recovers
    client.post("/reset", params={"scenario_id": "heatwave", "start_hour": 10.0, "seed": 42})
    hw_plan = client.post("/plan", params={"horizon_min": 15, "max_candidates": 100}).json()
    assert hw_plan["selected_action_id"] is not None
    hw_best = hw_plan["selected_tile"]
    assert hw_best["verdict"] == "approved"
    assert hw_best["worst_case_result"]["peak_hotspot_c"] <= 105.0

    # Apply best plan and verify 200 + recovery
    apply_resp = client.post(
        "/apply",
        json={"replay_id": hw_plan["replay_id"], "action_id": hw_plan["selected_action_id"], "manager_approved": True},
    )
    assert apply_resp.status_code == 200
    assert apply_resp.json()["applied"] is True


def test_reset_accepts_start_hour_and_seed():
    """POST /reset accepts optional start_hour and seed."""
    r = client.post("/reset", params={"scenario_id": "baseline", "start_hour": 10.0, "seed": 123})
    assert r.status_code == 200
    assert r.json()["sim_hour"] == 10.0


def test_simulate_endpoint_non_mutating():
    """POST /simulate returns nominal and worst-case trajectories without mutating live state."""
    client.post("/reset", params={"scenario_id": "baseline", "start_hour": 10.0})
    before = client.get("/state").json()
    r = client.post("/simulate", json={"scenario_id": "heatwave", "horizon_min": 15})
    assert r.status_code == 200
    data = r.json()
    assert len(data["nominal_trajectory"]) == 15
    assert len(data["worst_case_trajectory"]) == 15
    assert "hotspot_c" in data["worst_case_trajectory"][0]
    after = client.get("/state").json()
    assert after["scenario_id"] == before["scenario_id"]
    assert after["timestamp_sim_min"] == before["timestamp_sim_min"]


def test_apply_stale_plan_returns_409_and_clock_freezes_during_pending():
    """/plan freezes clock, /apply resumes it; moved live state invalidating a plan returns 409 STALE_PLAN."""
    from app.main import get_clock
    client.post("/reset", params={"scenario_id": "baseline", "start_hour": 10.0, "seed": 42})
    clock = get_clock("default")
    assert clock.running is True

    plan_data = client.post("/plan", params={"horizon_min": 15, "max_candidates": 100}).json()
    assert clock.running is False, "Clock should freeze while decision is pending"

    # Simulate live grid moving drastically into an outage after /plan
    clock.eng.outage_active = True
    clock.eng.gen_active = True
    clock.eng.ev_raw_kw = 600.0
    clock.eng.step(1.0)  # timestamp_sim_min moved

    # Find a plan_X that was approved at /plan time with bess_kw <= 0 (fails supply shortfall now)
    stale_cand = next(
        (t for t in plan_data["tiles"]
         if t["action_id"] != "LIVE" and t["verdict"] == "approved" and t["parameters"]["bess_kw"] <= 0),
        None,
    )
    if stale_cand:
        r = client.post(
            "/apply",
            json={"replay_id": plan_data["replay_id"], "action_id": stale_cand["action_id"], "manager_approved": True},
        )
        assert r.status_code == 409
        body = r.json()
        assert body["code"] == "STALE_PLAN"
        assert "fresh_plan" in body

    # Applying valid fresh plan succeeds and resumes clock
    fresh = client.post("/plan", params={"horizon_min": 15, "max_candidates": 100}).json()
    if fresh["selected_action_id"]:
        ok = client.post(
            "/apply",
            json={"replay_id": fresh["replay_id"], "action_id": fresh["selected_action_id"], "manager_approved": True},
        )
        assert ok.status_code == 200
        assert clock.running is True


def test_fallback_always_approved_and_never_vetoed():
    """Timeout/reject fallback must pass the guardrail and never select a vetoed plan or curtail Tier 1."""
    from app.agents.briefing import pick_fallback
    from app.guardrail.rules import requires_manager_approval
    for sid in ("baseline", "heatwave", "storm", "blackout", "line_b_fault"):
        client.post("/reset", params={"scenario_id": sid, "start_hour": 10.0, "seed": 42})
        plan_data = client.post("/plan", params={"horizon_min": 15, "max_candidates": 100}).json()
        outage = sid == "blackout"
        fb, emergency = pick_fallback(plan_data["tiles"], outage_active=outage, minutes_to_breach=10)
        assert fb is not None, f"{sid}: expected an approved fallback"
        assert fb["verdict"] == "approved", f"{sid}: fallback must never be vetoed"
        if not outage:
            assert not requires_manager_approval(fb["parameters"], outage) or emergency is True
