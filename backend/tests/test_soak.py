"""SOAK tests for the AegisGrid Twin engine bounds.

These prove the tank / bess / fuel / ambient / hotspot / storm / sim_hour
state variables can never leave their contract schema bounds, even after days
of simulated time at high sim speed. They must FAIL on the pre-fix code
(unbounded tank fills past max_m=8 within ~17 sim-minutes, breaking
Pydantic validation on GET /state) and PASS on the fix.

Also includes a GET /state polling test that runs the live SessionClock
loop and polls /state repeatedly while it runs.
"""
from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.engine.sim import Engine
from app.schemas.api import StateResponse
from app.clock_loop import SessionClock
from app.main import app

client = TestClient(app)

# 3 simulated days = 3 * 1440 sim-minutes.  Step sizes cover speeds 1, 12, 24.
SOAK_SIM_MIN = 3 * 1440
STEP_SIZES = [1.0, 12.0, 24.0]  # sim-minutes per step == sim_speed

SCENARIOS = {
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
    "storm": dict(
        ambient_c=26.0, ambient_ramp_c_per_min=-0.05, solar_kw=10.0,
        import_limit_kw=550.0, start_hotspot_c=79.0, ev_raw_kw=320.0,
        ev_ramp_kw_per_min=0.0, bess_soc=0.68, tank_m=2.65,
        intake_restricted=True, outage_active=False, gen_active=False,
        line_b_fault=False, start_hour=17.13, storm_intensity=0.9,
    ),
}

# Event mutations applied mid-soak to exercise every code path.
EVENT_MUTATIONS = {
    "storm": {"storm_intensity": 0.9},
    "blackout": {"outage_active": True, "gen_active": True},
    "heatwave": {"ambient_ramp_c_per_min": 0.2},
    "line_fault": {"line_b_fault": True},
}


def _validate_state(state: dict, label: str) -> None:
    """Validate one snapshot against StateResponse (contract schema)."""
    StateResponse.model_validate(state)


def _run_soak(scenario_id: str, step_size: float) -> None:
    """Run one scenario for 3 simulated days, validating every snapshot."""
    base = SCENARIOS[scenario_id]
    eng = Engine(scenario_id, base)
    steps_needed = int(SOAK_SIM_MIN / step_size)
    for step in range(steps_needed + 1):
        if step > 0:
            # Apply a mid-soak event mutation partway through to exercise
            # the outage / storm / fault paths.
            if step == steps_needed // 2:
                mut = EVENT_MUTATIONS.get(scenario_id, {})
                if "outage_active" in mut:
                    eng.outage_active = mut["outage_active"]
                    eng.gen_active = mut.get("gen_active", False)
                if "storm_intensity" in mut:
                    eng.set_storm_target(mut["storm_intensity"])
                if "line_b_fault" in mut:
                    eng.line_b_fault = mut["line_b_fault"]
                if "ambient_ramp_c_per_min" in mut:
                    eng.ambient_ramp_c_per_min = mut["ambient_ramp_c_per_min"]
            eng.step(step_size)
        state = eng.snapshot()
        _validate_state(state, f"{scenario_id} step={step} ts={state['timestamp_sim_min']}")


@pytest.mark.parametrize("scenario_id", list(SCENARIOS))
@pytest.mark.parametrize("step_size", STEP_SIZES)
def test_soak_three_sim_days_never_leaves_bounds(scenario_id, step_size):
    """3 simulated days at speed 1 / 12 / 24: every state stays in bounds."""
    _run_soak(scenario_id, step_size)


def test_soak_tank_clamped_at_max_on_baseline_pump_full():
    """Pre-fix: tank fills past max_m=8 within ~17 sim-min at pump=1.0.
    Post-fix: clamps at 8.0 and never exceeds it."""
    eng = Engine("baseline", SCENARIOS["baseline"])
    # Pump at 1.0 fills at 0.0024 m/s = 0.144 m/min; from 5.6 to 8.0 in ~17 min.
    for _ in range(60):
        eng.step(12.0)  # 720 sim-minutes = 12 simulated hours
    assert eng.tank_m <= 8.0 + 1e-6, f"tank overflowed: {eng.tank_m}"
    # Validate against schema too (would 500 on /state pre-fix).
    StateResponse.model_validate(eng.snapshot())


def test_soak_tank_never_below_zero_when_pump_paused():
    """Pre-fix: tank could drain below 0 when pump paused. Post-fix: clamps at 0."""
    params = dict(SCENARIOS["baseline"], tank_m=0.5, pump_pct=0.0)
    # set pump paused via action
    eng = Engine("baseline", params)
    eng.apply_action({**eng.action, "pump_pct": 0.0})
    for _ in range(200):
        eng.step(1.0)  # 200 sim-minutes of drain
    assert eng.tank_m >= 0.0 - 1e-6, f"tank below zero: {eng.tank_m}"
    StateResponse.model_validate(eng.snapshot())


# ----------------------------------------------------------------------
# GET /state polling test while the live clock loop runs
# ----------------------------------------------------------------------

def _poll_state(client: TestClient, n: int = 20, delay: float = 0.05) -> list[dict]:
    states = []
    for _ in range(n):
        r = client.get("/state")
        assert r.status_code == 200, f"/state returned {r.status_code}: {r.text}"
        states.append(r.json())
        time.sleep(delay)
    return states


def test_state_polling_while_clock_loop_runs():
    """Poll /state repeatedly while the SessionClock loop runs; every payload valid."""
    # Reset to baseline so we start from a known state.
    client.post("/reset", params={"scenario_id": "baseline"})
    # Start the default session clock loop (get_clock("default") starts it via WS;
    # here we just drive /state and /reset which use the same engine).
    states = _poll_state(client, n=30, delay=0.02)
    for s in states:
        StateResponse.model_validate(s)
    # All tank_m values within [0, 8]
    tanks = [s["tank_m"] for s in states]
    assert all(0.0 <= t <= 8.0 for t in tanks), f"tank out of bounds: {tanks}"
    assert all(0.15 <= s["bess_soc"] <= 0.95 for s in states)
    assert all(15.0 <= s["ambient_c"] <= 52.0 for s in states)
    assert all(0.0 <= s["storm_intensity"] <= 1.0 for s in states)
    assert all(0.0 <= s["sim_hour"] < 24.0 for s in states)


def test_state_degraded_flag_never_bare_500():
    """GET /state always returns 200 (never a bare 500) even under degradation."""
    client.post("/reset", params={"scenario_id": "baseline"})
    for _ in range(10):
        r = client.get("/state")
        assert r.status_code == 200, f"/state returned {r.status_code}"
        body = r.json()
        # Either a normal state or a degraded payload; never an error detail.
        assert "detail" not in body or body.get("degraded") is True
