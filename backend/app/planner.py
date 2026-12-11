"""Grid-search planner for the microgrid twin.

Simulates candidate actions, evaluates them against the guardrail,
ranks approved plans, and assembles 8 tiles (plan_A..plan_G + LIVE)
for the /plan endpoint. Builds the agent thinking trace (contract v2.4)
recording one step per stage as it happens.
"""

import hashlib
import json
import math
import random
import time
from typing import Any

from app.engine.sim import Engine
from app.engine.tiers import requires_manager_approval
from app.guardrail.rules import (
    REFUSED_OUT_OF_SCOPE,
    VETO_SUPPLY_SHORTFALL,
    check_action_bounds,
    check_bess_limits,
    check_supply_shortfall,
    check_trajectory,
    evaluate,
    requires_manager_approval as guardrail_requires_approval,
)
from app.agents.ranking import pick_best, rank_key
from app.agents.llm_candidates import (
    empty_llm_result,
    llm_candidates_enabled,
    propose_candidates,
)

# Candidate grid (from BACKEND_GUIDE.md §4.2)
BESS_KW_VALUES = list(range(-100, 401, 50))      # -100 to 400 in 50 kW steps
EV_THROTTLE_VALUES = [0.0, 0.1, 0.2, 0.35, 0.6]
COLD_STORAGE_VALUES = [False, True]
PUMP_PCT_VALUES = [0.0, 0.5, 1.0]
TIER2_CURTAIL_VALUES = [0.0, 0.25, 0.5]
REROUTE_VALUES = [False, True]

HORIZON_MIN = 15
MIN_CANDIDATES = 100
MAX_CANDIDATES = 200
DEFAULT_CANDIDATES = 60

# Worst-case modifiers (from backend-dev.md Task 1 defaults)
WORST_CASE_AMBIENT_RAMP_FACTOR = 1.33
WORST_CASE_EV_LOAD_FACTOR = 1.10
WORST_CASE_HOMES_LOAD_FACTOR = 1.10


def simulate(
    state: dict[str, Any],
    action: dict[str, Any],
    horizon_min: int = HORIZON_MIN,
    worst: bool = False,
    *,
    fast: bool = False,
    _precomputed_params: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Simulate an action for horizon_min sim-minutes.

    Returns a list of horizon_min state dicts (the timeline).
    Never mutates the live engine — creates a copy from the state dict.

    If worst=True, applies worst-case modifiers:
      - ambient ramp x1.33
      - EV and homes load +10%
    """
    params = _precomputed_params if _precomputed_params is not None else _state_to_params(state, worst=worst)
    eng = Engine(state["scenario_id"], params)
    eng.apply_action(action)

    timeline = []
    last_idx = horizon_min - 1
    if fast:
        snap_fast = eng.snapshot_fast
        for i in range(horizon_min):
            eng.step(1.0)
            if i < last_idx:
                timeline.append(snap_fast())
            else:
                timeline.append(eng.snapshot(include_guardrails=not worst))
    else:
        for _ in range(horizon_min):
            eng.step(1.0)
            timeline.append(eng.snapshot())

    return timeline


_SCENARIO_RAMP_DEFAULTS: dict[str, dict[str, float]] = {
    "heatwave": {"ambient_ramp_c_per_min": 0.15, "ev_ramp_kw_per_min": 8.0},
    "storm": {"ambient_ramp_c_per_min": -0.05, "ev_ramp_kw_per_min": 0.0},
    "blackout": {"ambient_ramp_c_per_min": 0.05, "ev_ramp_kw_per_min": 0.0},
}


def _state_to_params(
    state: dict[str, Any], worst: bool = False
) -> dict[str, Any]:
    """Build Engine params from a MicrogridState snapshot."""
    sid = state.get("scenario_id", "baseline")
    defaults = _SCENARIO_RAMP_DEFAULTS.get(sid, {})

    ambient_ramp = float(
        state.get(
            "_ambient_ramp_c_per_min",
            state.get("ambient_ramp_c_per_min", defaults.get("ambient_ramp_c_per_min", 0.0)),
        )
    )
    ev_ramp = float(
        state.get(
            "_ev_ramp_kw_per_min",
            state.get("ev_ramp_kw_per_min", defaults.get("ev_ramp_kw_per_min", 0.0)),
        )
    )
    ambient_c = float(state.get("ambient_c", 32.0))
    ambient_target_c = float(state.get("_ambient_target_c", ambient_c))
    storm_intensity = float(state.get("storm_intensity", 0.0))
    storm_target = float(state.get("_storm_target", storm_intensity))
    demand_mult = float(state.get("_demand_multiplier", 1.0))
    demand_mult_target = float(state.get("_demand_multiplier_target", demand_mult))

    if worst:
        ambient_ramp *= WORST_CASE_AMBIENT_RAMP_FACTOR
        if ambient_target_c > ambient_c:
            ambient_target_c = min(52.0, ambient_c + (ambient_target_c - ambient_c) * WORST_CASE_AMBIENT_RAMP_FACTOR)

    ev_raw_kw = float(state.get("ev_raw_kw", 160.0))
    homes_kw = float(state.get("homes_kw", 220.0))
    if worst:
        ev_raw_kw = min(600.0, ev_raw_kw * WORST_CASE_EV_LOAD_FACTOR)
        homes_kw = min(300.0, homes_kw * WORST_CASE_HOMES_LOAD_FACTOR)

    return {
        "scenario_id": sid,
        "start_hour": state.get("sim_hour", 14.0),
        "ambient_c": ambient_c,
        "ambient_target_c": ambient_target_c,
        "ambient_ramp_c_per_min": ambient_ramp,
        "solar_kw": state.get("solar_kw", 0.0),
        "import_limit_kw": state.get("import_limit_kw", 1000.0),
        "start_hotspot_c": state.get("hotspot_c", 85.0),
        "ev_raw_kw": ev_raw_kw,
        "ev_ramp_kw_per_min": ev_ramp,
        "bess_soc": state.get("bess_soc", 0.8),
        "tank_m": state.get("tank_m", 5.0),
        "intake_restricted": state.get("intake_restricted", False),
        "outage_active": state.get("outage_active", False),
        "gen_active": state.get("gen_active", False),
        "line_b_fault": state.get("line_b_fault", False),
        "line_c_fault": state.get("line_c_fault", False),
        "pump_available": state.get("pump_available", True),
        "fuel_hours": state.get("gen_fuel_hours", 8.0),
        "river_inflow": state.get("river_inflow", 0.0),
        "utility_available": state.get("utility_available", True),
        "ambient_c_override": state.get("ambient_c_override"),
        "line_fault": state.get("line_fault"),
        "clinic_telecom_kw": state.get("clinic_telecom_kw", 80.0),
        "homes_kw": homes_kw,
        "school_kw": state.get("school_kw", 60.0),
        "storm_intensity": storm_intensity,
        "storm_target": storm_target,
        "demand_multiplier": demand_mult,
        "demand_multiplier_target": demand_mult_target,
    }


def _make_action(
    bess_kw: float,
    ev_throttle_pct: float,
    cold_storage_curtailed: bool,
    pump_pct: float,
    homes_curtail_pct: float,
    school_curtail_pct: float,
    reroute_to_line_c: bool,
) -> dict[str, Any]:
    """Build an action dict from candidate parameters."""
    return {
        "bess_kw": bess_kw,
        "ev_throttle_pct": ev_throttle_pct,
        "cold_storage_curtailed": cold_storage_curtailed,
        "pump_pct": pump_pct,
        "homes_curtail_pct": homes_curtail_pct,
        "school_curtail_pct": school_curtail_pct,
        "reroute_to_line_c": reroute_to_line_c,
    }


def label_from_params(p: dict[str, Any]) -> str:
    """Plain-language label for a CandidatePlan.parameters dict.

    Examples:
        {} -> "Do nothing"
        {"bess_kw": 240, "ev_throttle_pct": 0.2} -> "Battery 240 kW + EV 20%"
        {"bess_kw": -50} -> "Battery charge 50 kW"
    """
    parts: list[str] = []
    bess_kw = p.get("bess_kw", 0.0)
    if bess_kw > 0:
        parts.append(f"Battery {bess_kw:.0f} kW")
    elif bess_kw < 0:
        parts.append(f"Battery charge {abs(bess_kw):.0f} kW")
    ev = p.get("ev_throttle_pct", 0.0)
    if ev > 0:
        parts.append(f"EV {int(ev * 100)}%")
    if p.get("cold_storage_curtailed"):
        parts.append("cold storage curtailed")
    pump = p.get("pump_pct", 1.0)
    if pump < 1.0:
        parts.append(f"pump {int(pump * 100)}%")
    if p.get("homes_curtail_pct", 0.0) > 0:
        parts.append(f"homes {int(p['homes_curtail_pct'] * 100)}%")
    if p.get("school_curtail_pct", 0.0) > 0:
        parts.append(f"school {int(p['school_curtail_pct'] * 100)}%")
    if p.get("reroute_to_line_c"):
        parts.append("reroute to Line C")
    if not parts:
        return "Do nothing"
    return " + ".join(parts)


def _candidate_label(action: dict[str, Any]) -> str:
    """Human-readable label for a candidate action (delegates to label_from_params)."""
    return label_from_params(action)


def _extract_results(
    traj: list[dict[str, Any]], state: dict[str, Any]
) -> dict[str, float]:
    """Extract nominal/worst-case result metrics from a trajectory."""
    if not traj:
        return {
            "peak_hotspot_c": state.get("hotspot_c", 0.0),
            "max_line_b_pu": state.get("line_b_pu", 0.0),
            "max_line_c_pu": state.get("line_c_pu", 0.0),
            "min_voltage_pu": state.get("bus_voltage_pu", 1.0),
            "min_tank_m": state.get("tank_m", 0.0),
            "energy_not_served_kwh": 0.0,
        }

    start_hotspot = state.get("hotspot_c", 0.0)
    if len(traj) > 3:
        hotspot_window = traj[7:] if start_hotspot > 105.0 else traj[3:]
        if not hotspot_window:
            hotspot_window = traj[-1:]
    else:
        hotspot_window = traj

    peak_hotspot = max(s.get("hotspot_c", 0.0) for s in hotspot_window)
    max_line_b = max(s.get("line_b_pu", 0.0) for s in traj)
    max_line_c = max(s.get("line_c_pu", 0.0) for s in traj)
    min_voltage = min(s.get("bus_voltage_pu", 1.0) for s in traj)
    min_tank = min(s.get("tank_m", 0.0) for s in traj)

    # ENS: curtailed demand (EV, cold storage, homes, school) + any import shortfall above limit
    import_limit = state.get("import_limit_kw", 1000.0)
    ens = 0.0
    for s in traj:
        ev = s.get("ev_throttle_pct", 0.0)
        ev_hub = s.get("ev_hub_kw", 0.0)
        ev_shed = (ev_hub * ev / (1.0 - ev)) if 0.0 < ev < 1.0 else 0.0

        cold_shed = max(0.0, 120.0 - s.get("cold_storage_kw", 120.0))

        h = s.get("homes_curtail_pct", 0.0)
        homes = s.get("homes_kw", 0.0)
        homes_shed = (homes * h / (1.0 - h)) if 0.0 < h < 1.0 else 0.0

        sc = s.get("school_curtail_pct", 0.0)
        school = s.get("school_kw", 0.0)
        school_shed = (school * sc / (1.0 - sc)) if 0.0 < sc < 1.0 else 0.0

        import_kw = s.get("import_kw", 0.0)
        shortfall = max(0.0, import_kw - import_limit)
        ens += (ev_shed + cold_shed + homes_shed + school_shed + shortfall) / 60.0

def _extract_results(
    traj: list[dict[str, Any]], state: dict[str, Any]
) -> dict[str, float]:
    """Extract nominal/worst-case result metrics from a trajectory."""
    if not traj:
        return {
            "peak_hotspot_c": state.get("hotspot_c", 0.0),
            "max_line_b_pu": state.get("line_b_pu", 0.0),
            "max_line_c_pu": state.get("line_c_pu", 0.0),
            "min_voltage_pu": state.get("bus_voltage_pu", 1.0),
            "min_tank_m": state.get("tank_m", 0.0),
            "energy_not_served_kwh": 0.0,
            "guardrails": _compute_guardrails_from_state(state),
        }

    start_hotspot = state.get("hotspot_c", 0.0)
    if len(traj) > 3:
        hotspot_window = traj[7:] if start_hotspot > 105.0 else traj[3:]
        if not hotspot_window:
            hotspot_window = traj[-1:]
    else:
        hotspot_window = traj

    peak_hotspot = max(s.get("hotspot_c", 0.0) for s in hotspot_window)
    max_line_b = max(s.get("line_b_pu", 0.0) for s in traj)
    max_line_c = max(s.get("line_c_pu", 0.0) for s in traj)
    min_voltage = min(s.get("bus_voltage_pu", 1.0) for s in traj)
    min_tank = min(s.get("tank_m", 0.0) for s in traj)

    # ENS: curtailed demand (EV, cold storage, homes, school) + any import shortfall above limit
    import_limit = state.get("import_limit_kw", 1000.0)
    ens = 0.0
    for s in traj:
        ev = s.get("ev_throttle_pct", 0.0)
        ev_hub = s.get("ev_hub_kw", 0.0)
        ev_shed = (ev_hub * ev / (1.0 - ev)) if 0.0 < ev < 1.0 else 0.0

        cold_shed = max(0.0, 120.0 - s.get("cold_storage_kw", 120.0))

        h = s.get("homes_curtail_pct", 0.0)
        homes = s.get("homes_kw", 0.0)
        homes_shed = (homes * h / (1.0 - h)) if 0.0 < h < 1.0 else 0.0

        sc = s.get("school_curtail_pct", 0.0)
        school = s.get("school_kw", 0.0)
        school_shed = (school * sc / (1.0 - sc)) if 0.0 < sc < 1.0 else 0.0

        import_kw = s.get("import_kw", 0.0)
        shortfall = max(0.0, import_kw - import_limit)
        ens += (ev_shed + cold_shed + homes_shed + school_shed + shortfall) / 60.0

    # Use the final state of the trajectory for guardrail values
    final = traj[-1] if traj else state
    return {
        "peak_hotspot_c": round(peak_hotspot, 2),
        "max_line_b_pu": round(max_line_b, 6),
        "max_line_c_pu": round(max_line_c, 6),
        "min_voltage_pu": round(min_voltage, 4),
        "min_tank_m": round(min_tank, 4),
        "energy_not_served_kwh": round(ens, 6),
        "guardrails": _compute_guardrails_from_state(final),
    }


def _compute_guardrails_from_state(s: dict[str, Any]) -> list[dict[str, Any]]:
    """Compute guardrail status for all 9 monitored limits from a state dict.
    
    Uses the same thresholds as the guardrail module (rules.py) for breach,
    and visual_thresholds for warn band.
    """
    import_limit = float(s.get("import_limit_kw", 1000.0))
    guardrails = []

    # GR_HOTSPOT
    hotspot = s.get("hotspot_c", 0.0)
    h_margin = 105.0 - hotspot
    h_status = "breach" if hotspot > 105.0 else ("warn" if hotspot > 95.0 else "ok")
    guardrails.append({
        "id": "GR_HOTSPOT", "label": "Transformer Hot-Spot",
        "value": round(hotspot, 1), "limit": 105.0,
        "margin": round(h_margin, 1), "status": h_status,
    })

    # GR_LINE_B
    line_b = s.get("line_b_pu", 0.0)
    lb_margin = 1.0 - line_b
    lb_status = "breach" if line_b > 1.0 else ("warn" if line_b > 0.9 else "ok")
    guardrails.append({
        "id": "GR_LINE_B", "label": "Line B Loading",
        "value": round(line_b, 3), "limit": 1.0,
        "margin": round(lb_margin, 3), "status": lb_status,
    })

    # GR_LINE_C
    line_c = s.get("line_c_pu", 0.0)
    lc_margin = 1.0 - line_c
    lc_status = "breach" if line_c > 1.0 else ("warn" if line_c > 0.9 else "ok")
    guardrails.append({
        "id": "GR_LINE_C", "label": "Line C Loading",
        "value": round(line_c, 3), "limit": 1.0,
        "margin": round(lc_margin, 3), "status": lc_status,
    })

    # GR_TANK
    tank = s.get("tank_m", 0.0)
    t_margin = tank - 2.4
    t_status = "breach" if tank < 2.4 else ("warn" if tank < 3.0 else "ok")
    guardrails.append({
        "id": "GR_TANK", "label": "Water Tank Level",
        "value": round(tank, 2), "limit": 2.4,
        "margin": round(t_margin, 2), "status": t_status,
    })

    # GR_BESS_SOC
    bess_soc = s.get("bess_soc", 0.5)
    bs_margin = bess_soc - 0.15
    bs_status = "breach" if bess_soc < 0.15 else ("warn" if bess_soc < 0.25 else "ok")
    guardrails.append({
        "id": "GR_BESS_SOC", "label": "BESS State of Charge",
        "value": round(bess_soc, 3), "limit": 0.15,
        "margin": round(bs_margin, 3), "status": bs_status,
    })

    # GR_BESS_POWER
    bess_kw = s.get("bess_kw", 0.0)
    bp_margin = 400.0 - abs(bess_kw)
    bp_status = "breach" if abs(bess_kw) > 400.0 else ("warn" if abs(bess_kw) > 350.0 else "ok")
    guardrails.append({
        "id": "GR_BESS_POWER", "label": "BESS Power",
        "value": round(bess_kw, 1), "limit": 400.0,
        "margin": round(bp_margin, 1), "status": bp_status,
    })

    # GR_IMPORT
    import_kw = s.get("import_kw", 0.0)
    im_margin = import_limit - import_kw
    im_status = "breach" if import_kw > import_limit else ("warn" if import_kw > import_limit * 0.9 else "ok")
    guardrails.append({
        "id": "GR_IMPORT", "label": "Utility Import",
        "value": round(import_kw, 1), "limit": round(import_limit, 1),
        "margin": round(im_margin, 1), "status": im_status,
    })

    # GR_FUEL
    fuel = s.get("gen_fuel_hours", 8.0)
    f_margin = fuel
    f_status = "breach" if fuel <= 0.0 else ("warn" if fuel < 2.0 else "ok")
    guardrails.append({
        "id": "GR_FUEL", "label": "Generator Fuel Hours",
        "value": round(fuel, 1), "limit": 0.0,
        "margin": round(f_margin, 1), "status": f_status,
    })

    # GR_VOLTAGE
    voltage = s.get("bus_voltage_pu", 1.0)
    v_margin = min(voltage - 0.85, 1.05 - voltage)
    v_status = "breach" if voltage < 0.85 or voltage > 1.05 else ("warn" if voltage < 0.90 or voltage > 1.00 else "ok")
    guardrails.append({
        "id": "GR_VOLTAGE", "label": "Bus Voltage",
        "value": round(voltage, 3), "limit": 1.05,
        "margin": round(v_margin, 3), "status": v_status,
    })

    return guardrails


def _evaluate_candidate(
    state: dict[str, Any],
    action: dict[str, Any],
    import_limit_kw: float,
    nominal_params: dict[str, Any] | None = None,
    worst_params: dict[str, Any] | None = None,
) -> tuple[dict[str, Any] | None, float, float]:
    """Evaluate a single candidate action.

    Returns (candidate_plan_dict or None, nominal_ms, worst_ms).
    Nominal and worst-case simulations are timed separately so the
    trace records real per-phase measurements (not a 50/50 apportionment).
    """
    _t0 = _now_ms()
    # 1. Bounds check
    bounds_v = check_action_bounds(action)
    if not bounds_v.approved:
        return None, 0.0, 0.0  # Refused — out of scope

    # 2. Nominal simulation (separate timer)
    t_nominal_start = _now_ms()
    nominal_traj = simulate(
        state, action, HORIZON_MIN, worst=False,
        fast=True, _precomputed_params=nominal_params,
    )
    nominal_ms = _now_ms() - t_nominal_start
    nominal_result = _extract_results(nominal_traj, state)

    # 3. Worst-case simulation (separate timer)
    t_worst_start = _now_ms()
    worst_traj = simulate(
        state, action, HORIZON_MIN, worst=True,
        fast=True, _precomputed_params=worst_params,
    )
    worst_ms = _now_ms() - t_worst_start
    worst_result = _extract_results(worst_traj, state)

    # 4. Guardrail trajectory check on worst-case run
    final_state_wc = worst_traj[-1] if worst_traj else state
    bounds_v, traj_v = evaluate(
        action,
        worst_traj,
        state,
        import_limit_kw=import_limit_kw,
        bess_soc=state.get("bess_soc", 0.5),
        final_state=final_state_wc,
    )
    if not bounds_v.approved:
        return None, 0.0, 0.0  # Refused — out of scope

    # Determine verdict from trajectory/bess/supply check
    if not traj_v.approved:
        verdict = "vetoed"
        veto_reason = traj_v.code
        first_breach = _find_first_breach(
            worst_traj, action, state, import_limit_kw, veto_reason
        )
    else:
        verdict = "approved"
        veto_reason = None
        first_breach = None

    # ENS from worst-case trajectory
    ens_kwh = worst_result["energy_not_served_kwh"]
    bess_kw = action["bess_kw"]
    worst_peak_c = worst_result["peak_hotspot_c"]

    rk = rank_key(ens_kwh, bess_kw, worst_peak_c)
    score = 1e12 * ens_kwh + 1e6 * (0.25 * abs(bess_kw)) + worst_peak_c

    # Build timeline (15 points from nominal run)
    timeline = [
        {
            "t_min": s["timestamp_sim_min"],
            "hotspot_c": s["hotspot_c"],
            "load_pu": s["load_pu"],
            "tank_m": s["tank_m"],
            "line_b_pu": s["line_b_pu"],
            "line_c_pu": s["line_c_pu"],
        }
        for s in nominal_traj
    ]

    # Final state = last point of nominal trajectory
    final_state = nominal_traj[-1] if nominal_traj else state

    return {
        "verdict": verdict,
        "veto_reason": veto_reason,
        "_first_breach": first_breach,
        "ens_kwh": ens_kwh,
        "bess_kw": bess_kw,
        "worst_peak_c": worst_peak_c,
        "rank_key": rk,
        "score": score,
        "nominal_result": nominal_result,
        "worst_case_result": worst_result,
        "timeline": timeline,
        "final_state": final_state,
        "action": action,
    }, nominal_ms, worst_ms


def _action_key(action: dict[str, Any]) -> tuple[Any, ...]:
    """Canonical hashable key for exact deduplication of control lever dicts."""
    return (
        round(float(action.get("bess_kw", 0.0)), 4),
        round(float(action.get("ev_throttle_pct", 0.0)), 4),
        bool(action.get("cold_storage_curtailed", False)),
        round(float(action.get("pump_pct", 1.0)), 4),
        round(float(action.get("homes_curtail_pct", 0.0)), 4),
        round(float(action.get("school_curtail_pct", 0.0)), 4),
        bool(action.get("reroute_to_line_c", False)),
    )


def _find_first_breach(
    worst_traj: list[dict[str, Any]],
    action: dict[str, Any],
    state: dict[str, Any],
    import_limit_kw: float,
    veto_code: str | None,
) -> dict[str, Any] | None:
    """Locate earliest worst-case step violating the given guardrail veto_code."""
    if not veto_code or not worst_traj:
        return None

    start_hotspot = state.get("hotspot_c", 0.0)
    is_multi = len(worst_traj) > 3
    if veto_code == "VETO_HOTSPOT":
        start_idx = (7 if start_hotspot > HOTSPOT_LIMIT_C else 3) if is_multi else 0
        window = worst_traj[start_idx:] or worst_traj[-1:]
        offset = start_idx if worst_traj[start_idx:] else len(worst_traj) - 1
        for i, s in enumerate(window):
            v = float(s.get("hotspot_c", 0.0))
            if v > HOTSPOT_LIMIT_C:
                return {
                    "t_min": offset + i + 1,
                    "metric": "hotspot_c",
                    "value": round(v, 2),
                    "limit": HOTSPOT_LIMIT_C,
                }
    elif veto_code == "VETO_LINE_B_AMPACITY":
        for i, s in enumerate(worst_traj):
            v = float(s.get("line_b_pu", 0.0))
            if v > LINE_MAX_PU:
                return {
                    "t_min": i + 1,
                    "metric": "line_b_pu",
                    "value": round(v, 3),
                    "limit": LINE_MAX_PU,
                }
    elif veto_code == "VETO_LINE_C_AMPACITY":
        for i, s in enumerate(worst_traj):
            v = float(s.get("line_c_pu", 0.0))
            if v > LINE_MAX_PU:
                return {
                    "t_min": i + 1,
                    "metric": "line_c_pu",
                    "value": round(v, 3),
                    "limit": LINE_MAX_PU,
                }
    elif veto_code == "VETO_TANK_MIN":
        for i, s in enumerate(worst_traj):
            v = float(s.get("tank_m", 0.0))
            if v < TANK_MIN_M:
                return {
                    "t_min": i + 1,
                    "metric": "tank_m",
                    "value": round(v, 2),
                    "limit": TANK_MIN_M,
                }
    elif veto_code == "VETO_IMPORT_LIMIT":
        for i, s in enumerate(worst_traj):
            v = float(s.get("import_kw", 0.0))
            if v > import_limit_kw:
                return {
                    "t_min": i + 1,
                    "metric": "import_kw",
                    "value": round(v, 1),
                    "limit": round(import_limit_kw, 1),
                }
    elif veto_code == VETO_SUPPLY_SHORTFALL:
        last = worst_traj[-1]
        supply = (
            float(last.get("solar_kw", 0.0))
            + float(action.get("bess_kw", 0.0))
            + float(last.get("gen_kw", 0.0))
        )
        demand = float(last.get("bus_demand_kw", 0.0))
        return {
            "t_min": len(worst_traj),
            "metric": "supply_kw",
            "value": round(supply, 1),
            "limit": round(demand, 1),
        }
    elif veto_code == "VETO_BESS_LIMIT":
        bess_soc = float(state.get("bess_soc", 0.5))
        return {
            "t_min": 1,
            "metric": "bess_soc",
            "value": round(bess_soc, 3),
            "limit": 0.15 if bess_soc < 0.15 else 0.95,
        }

    return None


def generate_candidates(
    state: dict[str, Any],
    seed: int,
    max_candidates: int = MAX_CANDIDATES,
) -> list[dict[str, Any]]:
    """Generate candidate actions via seeded grid search.

    Always includes do-nothing. Tier 2 curtailment (homes/school)
    only included when needed (non-zero values sampled).
    """
    rng = random.Random(seed)
    candidates = []

    # Always include do-nothing
    candidates.append(
        _make_action(0.0, 0.0, False, 1.0 if not state.get("outage_active", False) else 0.0, 0.0, 0.0, False)
    )

    # Always include guaranteed Tier-3 emergency safe candidate (max BESS discharge,
    # max EV throttle, cold storage curtailed, no Tier-1/Tier-2 curtailment) so
    # fallback never lacks a guardrail-approved Tier-3 option when one exists.
    line_b_fault = state.get("line_b_fault", False)
    outage_active = state.get("outage_active", False)
    tier3_emergency = _make_action(
        400.0, 0.6, True, 0.0 if outage_active else 0.5, 0.0, 0.0, line_b_fault,
    )
    if tier3_emergency not in candidates:
        candidates.append(tier3_emergency)

    # Also include full-shed emergency candidate (Tier-2 max) for extreme cases
    tier2_emergency = _make_action(
        400.0, 0.6, True, 0.0 if outage_active else 0.5, 0.5, 0.5, line_b_fault,
    )
    if tier2_emergency not in candidates:
        candidates.append(tier2_emergency)

    # Generate sampled candidates from the grid

    while len(candidates) < max_candidates:
        bess_kw = float(rng.choice(BESS_KW_VALUES))
        ev_throttle = float(rng.choice(EV_THROTTLE_VALUES))
        cold_curtailed = rng.choice(COLD_STORAGE_VALUES)
        pump_pct = float(rng.choice(PUMP_PCT_VALUES))

        # Tier 2 curtailment: only include non-zero values sometimes
        if rng.random() < 0.4:  # 40% chance of Tier 2 curtailment
            homes_curtail = float(rng.choice(TIER2_CURTAIL_VALUES[1:]))  # exclude 0.0
            school_curtail = float(rng.choice(TIER2_CURTAIL_VALUES[1:]))
        else:
            homes_curtail = 0.0
            school_curtail = 0.0

        reroute = (
            rng.choice(REROUTE_VALUES)
            if line_b_fault
            else False
        )

        action = _make_action(
            bess_kw, ev_throttle, cold_curtailed, pump_pct,
            homes_curtail, school_curtail, reroute,
        )

        # Avoid duplicates
        if action not in candidates:
            candidates.append(action)

    return candidates[:max_candidates]


# Trace stage order (contract v2.4 constants.trace_stages)
TRACE_STAGES = [
    "detect",
    "generate",
    "simulate_nominal",
    "simulate_worst",
    "guardrail",
    "rank",
    "select",
    "approval",
]

# Contract limits used in trace text
HOTSPOT_LIMIT_C = 105.0
TANK_MIN_M = 2.4
LINE_MAX_PU = 1.0


def _now_ms() -> float:
    """Return monotonic time in milliseconds."""
    return time.perf_counter() * 1000.0


def _trace_step(
    n: int,
    stage: str,
    title: str,
    detail: str,
    elapsed_ms: float,
    counts: dict[str, int],
    highlight_action_ids: list[str],
) -> dict[str, Any]:
    """Build a single PlanTrace step."""
    return {
        "n": n,
        "stage": stage,
        "title": title[:90],
        "detail": detail[:400],
        "elapsed_ms": round(elapsed_ms, 2),
        "counts": counts,
        "highlight_action_ids": highlight_action_ids,
    }


def _detect_step(
    state: dict[str, Any],
    elapsed_ms: float,
    highlighted: list[str],
) -> dict[str, Any]:
    """Stage 1: detect — determine whether action is needed from current state."""
    hotspot = state.get("hotspot_c", 0.0)
    outage = state.get("outage_active", False)
    line_b_fault = state.get("line_b_fault", False)

    if outage:
        title = "Utility supply lost"
        detail = (
            f"Islanded on solar and battery: "
            f"{state.get('solar_kw', 0):.0f} kW of supply against "
            f"{state.get('bus_demand_kw', 0):.0f} kW of demand if nothing is shed."
        )
    elif hotspot > HOTSPOT_LIMIT_C:
        title = "Forecast breach detected"
        detail = (
            f"{state.get('scenario_id', 'scenario')}: with no action the transformer "
            f"hot-spot would exceed {HOTSPOT_LIMIT_C:.0f} C "
            f"(currently {hotspot:.1f} C)."
        )
    elif line_b_fault:
        title = "Line B fault detected"
        detail = (
            "Line B is faulted; rerouting onto Line C must be checked for ampacity."
        )
    else:
        title = "Nominal conditions"
        detail = (
            f"Transformer hot-spot {hotspot:.1f} C is within the {HOTSPOT_LIMIT_C:.0f} C limit; "
            "checking whether any action improves the forecast."
        )

    return _trace_step(
        1, "detect", title, detail, elapsed_ms, {}, highlighted,
    )


def _build_trace(
    state: dict[str, Any],
    seed: int,
    max_candidates: int,
    candidate_actions: list[dict[str, Any]],
    evaluated: list[dict[str, Any]],
    best: dict[str, Any] | None,
    outage_active: bool,
    import_limit_kw: float,
    stage_timings: dict[str, float],
    highlight_by_stage: dict[str, list[str]],
    gen_counts: dict[str, int] | None = None,
) -> list[dict[str, Any]]:
    """Build the full PlanTrace from real run data.

    Every count and number comes from the actual run — nothing is invented.
    elapsed_ms values are real timings (excluded from the replay hash).
    """
    total_candidates = len(candidate_actions)
    approved_list = [e for e in evaluated if e["verdict"] == "approved"]
    vetoed_list = [e for e in evaluated if e["verdict"] == "vetoed"]

    # Guardrail veto code counts from actual run
    veto_code_counts: dict[str, int] = {}
    for e in vetoed_list:
        vr = e.get("veto_reason")
        if vr and vr.startswith("VETO_"):
            veto_code_counts[vr] = veto_code_counts.get(vr, 0) + 1
    vetoed_total = len(vetoed_list)
    approved_total = len(approved_list)

    # Ranked count
    ranked_total = len(approved_list)

    # Highlight action ids per stage
    detect_highlight = highlight_by_stage.get("detect", [])
    generate_highlight = highlight_by_stage.get("generate", [])
    guardrail_highlight = highlight_by_stage.get("guardrail", [])
    rank_highlight = highlight_by_stage.get("rank", [])
    select_highlight = highlight_by_stage.get("select", [])
    approval_highlight = highlight_by_stage.get("approval", [])

    # Approval detail
    requires_approval = guardrail_requires_approval(
        best["action"] if best else {}, outage_active
    )
    if requires_approval:
        approval_title = "Manager approval required"
        approval_detail = (
            f"Outage and Tier 2 curtailment. Waiting up to "
            f"{_approval_deadline_s()} s; "
            f"with no reply the agent runs the fallback plan as an emergency override."
        )
    else:
        approval_title = "No manager approval needed"
        if best is not None:
            approval_detail = (
                "Tier 3 loads only. The plan is applied automatically and "
                "the manager receives the briefing."
            )
        else:
            approval_detail = "No plan selected; nothing requires approval."

    t_detect = stage_timings.get("detect", 0.0)
    t_generate = stage_timings.get("generate", 0.0)
    t_sim_nominal = stage_timings.get("simulate_nominal", 0.0)
    t_sim_worst = stage_timings.get("simulate_worst", 0.0)
    t_guardrail = stage_timings.get("guardrail", 0.0)
    t_rank = stage_timings.get("rank", 0.0)
    t_select = stage_timings.get("select", 0.0)
    t_approval = stage_timings.get("approval", 0.0)

    # Cumulative elapsed_ms per step (like the mock traces: each step's elapsed_ms
    # is the cumulative wall time since the planner started)
    cum_detect = t_detect
    cum_generate = t_detect + t_generate
    cum_sim_nominal = cum_generate + t_sim_nominal
    cum_sim_worst = cum_sim_nominal + t_sim_worst
    cum_guardrail = cum_sim_worst + t_guardrail
    cum_rank = cum_guardrail + t_rank
    cum_select = cum_rank + t_select
    cum_approval = cum_select + t_approval

    trace: list[dict[str, Any]] = []

    # Step 1: detect
    trace.append(_detect_step(state, cum_detect, detect_highlight))

    # Step 2: generate
    has_tier2 = any(
        e["action"].get("homes_curtail_pct", 0) > 0
        or e["action"].get("school_curtail_pct", 0) > 0
        for e in evaluated
    )
    if gen_counts is not None:
        gen_detail = (
            f"Grid {gen_counts['grid']}, llm proposed {gen_counts['llm_proposed']}, "
            f"llm accepted {gen_counts['llm_accepted']}, llm refused {gen_counts['llm_refused']}, "
            f"duplicates {gen_counts['duplicates']}. Tier 2 curtailment was {'not ' if not has_tier2 else ''}needed."
        )
        step2_counts = {
            "candidates": total_candidates,
            "grid": gen_counts["grid"],
            "llm_proposed": gen_counts["llm_proposed"],
            "llm_accepted": gen_counts["llm_accepted"],
            "llm_refused": gen_counts["llm_refused"],
            "duplicates": gen_counts["duplicates"],
        }
    else:
        gen_detail = (
            f"Battery from -100 to 400 kW, EV throttle up to 60%, cold storage and pump options. "
            f"Tier 2 curtailment was {'not ' if not has_tier2 else ''}needed."
        )
        step2_counts = {"candidates": total_candidates}

    trace.append(_trace_step(
        2, "generate",
        f"Generated {total_candidates} candidate plans",
        gen_detail,
        cum_generate,
        step2_counts,
        generate_highlight,
    ))

    # Step 3: simulate_nominal
    trace.append(_trace_step(
        3, "simulate_nominal",
        "Simulated every plan for 15 minutes",
        "Forecast case: expected ambient and load.",
        cum_sim_nominal,
        {"simulations": total_candidates},
        [],
    ))

    # Step 4: simulate_worst
    trace.append(_trace_step(
        4, "simulate_worst",
        "Re-ran every plan in the worst case",
        "Ambient ramp x1.33, EV and homes load +10%.",
        cum_sim_worst,
        {"simulations": total_candidates},
        [],
    ))

    # Step 5: guardrail
    # Build veto detail like the mocks: "Vetoed 71: hot-spot above 105 C (58), Line B above 1.00 pu (9), tank below 2.4 m (4). 29 passed."
    veto_parts: list[str] = []
    code_label_map = {
        "VETO_HOTSPOT": "hot-spot above 105 C",
        "VETO_LINE_B_AMPACITY": "Line B above 1.00 pu",
        "VETO_LINE_C_AMPACITY": "Line C above 1.00 pu",
        "VETO_TANK_MIN": "tank below 2.4 m",
        "VETO_TIER1_IMMUTABLE": "attempt to curtail hospital/telecom",
        "VETO_SUPPLY_SHORTFALL": "islanded supply below demand",
        "VETO_IMPORT_LIMIT": "import above the scenario limit",
        "VETO_BESS_LIMIT": "BESS power or SoC outside limits",
    }
    for code in [
        "VETO_HOTSPOT", "VETO_LINE_B_AMPACITY", "VETO_LINE_C_AMPACITY",
        "VETO_TANK_MIN", "VETO_TIER1_IMMUTABLE", "VETO_SUPPLY_SHORTFALL",
        "VETO_IMPORT_LIMIT", "VETO_BESS_LIMIT",
    ]:
        if veto_code_counts.get(code, 0) > 0:
            veto_parts.append(f"{code_label_map[code]} ({veto_code_counts[code]})")
    veto_detail = ", ".join(veto_parts) if veto_parts else "no vetoes"
    guardrail_detail = (
        f"Vetoed {vetoed_total}: {veto_detail}. {approved_total} passed."
    )

    trace.append(_trace_step(
        5, "guardrail",
        "Guardrail checked every worst-case run",
        guardrail_detail,
        cum_guardrail,
        {"approved": approved_total, "vetoed": vetoed_total, **veto_code_counts},
        guardrail_highlight,
    ))

    # Step 6: rank
    trace.append(_trace_step(
        6, "rank",
        f"Ranked the {ranked_total} approved plans",
        "Order: least energy not served, then least battery use, then lowest peak hot-spot.",
        cum_rank,
        {"ranked": ranked_total},
        rank_highlight,
    ))

    # Step 7: select
    if best is not None:
        best_label = _candidate_label(best["action"])
        select_title = f"Selected {best['action_id'] if 'action_id' in best else 'best plan'}: {best_label}"
        select_detail = (
            f"Worst-case hot-spot {best['worst_peak_c']:.1f} C stays within the limit "
            f"and it sheds only {best['ens_kwh']:.1f} kWh."
        )
    else:
        select_title = "No approved plan selected"
        select_detail = "Every candidate was vetoed by the guardrail."
    trace.append(_trace_step(
        7, "select", select_title, select_detail,
        cum_select,
        {},
        select_highlight,
    ))

    # Step 8: approval
    trace.append(_trace_step(
        8, "approval", approval_title, approval_detail,
        cum_approval,
        {},
        approval_highlight,
    ))

    return trace


def _approval_deadline_s() -> int:
    """Return the manager approval deadline in seconds from constants.approval."""
    return 90


def build_tiles(
    state: dict[str, Any],
    seed: int | None = None,
    max_candidates: int = MAX_CANDIDATES,
    return_trace: bool = False,
    *,
    include_llm_candidates: bool | None = None,
    event_summary: str | None = None,
    stored_llm_result: dict[str, Any] | None = None,
    llm_client: Any = None,
) -> dict[str, Any]:
    """Build 8 tiles (plan_A..plan_G + LIVE) from the current state.

    Returns a dict with all fields needed for PlanResponse, plus an
    internal "trace" key (PlanTrace) when return_trace is True.
    """
    if seed is None:
        seed = 42  # Deterministic default

    stage_timings: dict[str, float] = {}

    import_limit_kw = state.get("import_limit_kw", 1000.0)
    outage_active = state.get("outage_active", False)

    # ---- Stage 1: detect ----
    t_detect_start = _now_ms()
    # Highlight the plan that currently looks most relevant (do-nothing / LIVE)
    detect_highlight = ["plan_A"]
    stage_timings["detect"] = _now_ms() - t_detect_start

    # ---- Stage 2: generate ----
    t_generate_start = _now_ms()
    grid_actions = generate_candidates(state, seed, max_candidates)
    grid_generate_ms = _now_ms() - t_generate_start

    # Hybrid LLM proposals (isolated outside planner compute timing)
    use_llm = (
        llm_candidates_enabled(for_clock_loop=False)
        if include_llm_candidates is None
        else bool(include_llm_candidates)
    )
    if stored_llm_result is not None:
        llm_raw = stored_llm_result
    elif use_llm:
        llm_raw = propose_candidates(
            state,
            event_summary=event_summary or f"scenario:{state.get('scenario_id', 'baseline')}",
            client=llm_client,
        )
    else:
        llm_raw = empty_llm_result(status="disabled", model="none")

    t_merge_start = _now_ms()
    seen_owner: dict[tuple[Any, ...], str] = {}
    pool_entries: list[dict[str, Any]] = []
    for act in grid_actions:
        k = _action_key(act)
        if k not in seen_owner:
            seen_owner[k] = "grid"
            pool_entries.append({"action": act, "source": "grid", "proposal_id": None})

    raw_proposals = llm_raw.get("proposals") or []
    dedupe_by_pid: dict[str, dict[str, Any]] = {}
    n_refused = 0
    n_dups = 0
    n_accepted = 0

    for prop in raw_proposals:
        pid = prop.get("proposal_id", "")
        bounds = prop.get("bounds") or {}
        if bounds.get("status") != "pass":
            n_refused += 1
            continue
        act = prop.get("levers") or {}
        k = _action_key(act)
        if k in seen_owner:
            n_dups += 1
            dedupe_by_pid[pid] = {"status": "duplicate", "duplicate_of": seen_owner[k]}
            continue
        if n_accepted >= 8:
            continue
        seen_owner[k] = pid
        n_accepted += 1
        dedupe_by_pid[pid] = {"status": "kept", "duplicate_of": None}
        pool_entries.append({"action": act, "source": "llm", "proposal_id": pid})

    candidate_actions = [p["action"] for p in pool_entries]
    gen_counts = {
        "grid": len(grid_actions),
        "llm_proposed": len(raw_proposals),
        "llm_accepted": n_accepted,
        "llm_refused": n_refused,
        "duplicates": n_dups,
    }
    stage_timings["generate"] = grid_generate_ms + (_now_ms() - t_merge_start)

    # ---- Stages 3 & 4: simulate_nominal / simulate_worst ----
    # Nominal and worst-case are timed separately (not 50/50 apportioned).
    sim_nominal_total_ms = 0.0
    sim_worst_total_ms = 0.0

    # Evaluate each candidate (runs nominal + worst-case simulation + guardrail)
    nominal_params = _state_to_params(state, worst=False)
    worst_params = _state_to_params(state, worst=True)
    evaluated = []
    eval_by_pid: dict[str, dict[str, Any]] = {}
    for entry in pool_entries:
        result, nominal_ms, worst_ms = _evaluate_candidate(
            state, entry["action"], import_limit_kw,
            nominal_params=nominal_params, worst_params=worst_params,
        )
        sim_nominal_total_ms += nominal_ms
        sim_worst_total_ms += worst_ms
        if result is not None:
            result["source"] = entry["source"]
            result["proposal_id"] = entry["proposal_id"]
            evaluated.append(result)
            if entry["proposal_id"]:
                eval_by_pid[entry["proposal_id"]] = result

    stage_timings["simulate_nominal"] = sim_nominal_total_ms
    stage_timings["simulate_worst"] = sim_worst_total_ms

    # ---- Stage 5: guardrail ----
    t_guardrail_start = _now_ms()
    # Guardrail results are already in evaluated (verdict/veto_reason per candidate)
    stage_timings["guardrail"] = _now_ms() - t_guardrail_start

    # ---- Stage 6: rank ----
    t_rank_start = _now_ms()

    approved = [e for e in evaluated if e["verdict"] == "approved"]
    vetoed = [e for e in evaluated if e["verdict"] == "vetoed"]

    # Prefer Tier-3 / zero-curtailment plans before Tier-2 (homes/school) shedding;
    # within each policy tier sort strictly by rank_key (ENS, battery kWh, peak hotspot).
    def _tier2_flag(e: dict[str, Any]) -> int:
        act = e["action"]
        return 1 if (act.get("homes_curtail_pct", 0.0) > 0 or act.get("school_curtail_pct", 0.0) > 0) else 0

    approved_sorted = sorted(approved, key=lambda e: (_tier2_flag(e), e["rank_key"]))
    best = approved_sorted[0] if approved_sorted else None

    # Identify do-nothing baseline candidate so plan_A is ALWAYS the "Do nothing" reference tile
    # per contract/AGENTS.md: [plan_A = do-nothing, plan_B..D = top 3 approved, plan_E..G = top 3 vetoed].
    def _is_do_nothing_act(act: dict[str, Any]) -> bool:
        return (
            act.get("bess_kw", 0.0) == 0.0
            and act.get("ev_throttle_pct", 0.0) == 0.0
            and not act.get("cold_storage_curtailed", False)
            and act.get("homes_curtail_pct", 0.0) == 0.0
            and act.get("school_curtail_pct", 0.0) == 0.0
            and not act.get("reroute_to_line_c", False)
        )

    do_nothing_eval = next((e for e in evaluated if _is_do_nothing_act(e["action"])), None)

    stage_timings["rank"] = _now_ms() - t_rank_start

    # ---- Stage 7: select ----
    t_select_start = _now_ms()

    # 3 most instructive vetoed (excluding do_nothing_eval if already anchored at plan_A):
    vetoed_by_criteria = {
        "hotspot": None,
        "line_c": None,
        "tank": None,
    }

    for e in vetoed:
        if e is do_nothing_eval:
            continue
        wc = e["worst_case_result"]
        if (
            wc["peak_hotspot_c"] > HOTSPOT_LIMIT_C
            and (
                vetoed_by_criteria["hotspot"] is None
                or wc["peak_hotspot_c"]
                < vetoed_by_criteria["hotspot"]["worst_case_result"]["peak_hotspot_c"]
            )
        ):
            vetoed_by_criteria["hotspot"] = e
        if wc["max_line_c_pu"] > LINE_MAX_PU and vetoed_by_criteria["line_c"] is None:
            vetoed_by_criteria["line_c"] = e
        if wc["min_tank_m"] < TANK_MIN_M and vetoed_by_criteria["tank"] is None:
            vetoed_by_criteria["tank"] = e

    instructive_vetoed = [
        v for v in vetoed_by_criteria.values() if v is not None
    ][:3]

    # Compose 7 candidate tiles: [do-nothing] + up to 3 best approved alternatives + up to 3 vetoed
    candidate_tiles: list[Any] = []
    if do_nothing_eval is not None:
        candidate_tiles.append(do_nothing_eval)

    best_three = [e for e in approved_sorted if e is not do_nothing_eval][:3]
    for e in best_three:
        if len(candidate_tiles) < 7:
            candidate_tiles.append(e)

    for v in instructive_vetoed:
        if len(candidate_tiles) < 7 and v not in candidate_tiles:
            candidate_tiles.append(v)

    # Fill remaining slots with any approved or vetoed candidates not already placed
    remaining_slots = 7 - len(candidate_tiles)
    if remaining_slots > 0:
        used_ids = {id(e) for e in candidate_tiles}
        for e in evaluated:
            if id(e) not in used_ids and len(candidate_tiles) < 7:
                candidate_tiles.append(e)
                used_ids.add(id(e))

    # Ensure exactly 7 candidates
    while len(candidate_tiles) < 7:
        candidate_tiles.append(evaluated[0] if evaluated else None)

    candidate_tiles = candidate_tiles[:7]

    ranked_for_highlight = approved_sorted[:3]
    rank_highlight = [
        f"plan_{chr(ord('A') + candidate_tiles.index(e))}"
        for e in ranked_for_highlight
        if e in candidate_tiles
    ]

    stage_timings["select"] = _now_ms() - t_select_start

    # Build tiles list (plan_A..plan_G)
    tiles = []
    for i, e in enumerate(candidate_tiles):
        action_id = f"plan_{chr(ord('A') + i)}"
        tiles.append({
            "action_id": action_id,
            "label": _candidate_label(e["action"]),
            "source": e.get("source", "grid"),
            "parameters": e["action"],
            "nominal_result": e["nominal_result"],
            "worst_case_result": e["worst_case_result"],
            "verdict": e["verdict"],
            "veto_reason": e["veto_reason"],
            "score": e["score"],
            "timeline": e["timeline"],
            "final_state": e["final_state"],
        })

    # LIVE tile (index 7)
    if best is not None:
        best_in_tiles = best in candidate_tiles
        live_action_id = (
            f"plan_{chr(ord('A') + candidate_tiles.index(best))}"
            if best_in_tiles else "plan_A"
        )
        live_action = best["action"]
        live_source = best.get("source", "grid")
        live_label = _candidate_label(live_action)
        live_verdict = best["verdict"]
        live_veto_reason = best["veto_reason"]
        live_nominal = best["nominal_result"]
        live_worst = best["worst_case_result"]
        live_timeline = best["timeline"]
        live_final = best["final_state"]
        live_score = best["score"]
    else:
        # No approved plan — LIVE is do-nothing
        do_nothing = _make_action(
            0.0, 0.0, False,
            1.0 if not outage_active else 0.0,
            0.0, 0.0, False,
        )
        live_result, _, _ = _evaluate_candidate(state, do_nothing, import_limit_kw)
        if live_result is None:
            live_result = {
                "verdict": "vetoed",
                "veto_reason": "REFUSED_OUT_OF_SCOPE",
                "ens_kwh": 0.0,
                "bess_kw": 0.0,
                "worst_peak_c": state.get("hotspot_c", 0.0),
                "rank_key": rank_key(0.0, 0.0, state.get("hotspot_c", 0.0)),
                "score": 0.0,
                "nominal_result": _extract_results([], state),
                "worst_case_result": _extract_results([], state),
                "timeline": [],
                "final_state": state,
                "action": do_nothing,
            }
        live_action_id = "plan_A"
        live_action = live_result["action"]
        live_source = "grid"
        live_label = _candidate_label(live_action)
        live_verdict = live_result["verdict"]
        live_veto_reason = live_result["veto_reason"]
        live_nominal = live_result["nominal_result"]
        live_worst = live_result["worst_case_result"]
        live_timeline = live_result["timeline"]
        live_final = live_result["final_state"]
        live_score = live_result["score"]

    tiles.append({
        "action_id": "LIVE",
        "label": live_label,
        "source": live_source,
        "parameters": live_action,
        "nominal_result": live_nominal,
        "worst_case_result": live_worst,
        "verdict": live_verdict,
        "veto_reason": live_veto_reason,
        "score": live_score,
        "timeline": live_timeline,
        "final_state": live_final,
    })

    # Build full LLM Evidence Ledger
    approved_pos_by_id = {id(ev): idx + 1 for idx, ev in enumerate(approved_sorted)}
    ledger_proposals: list[dict[str, Any]] = []
    summary_approved = 0
    summary_vetoed = 0
    summary_in_top3 = 0
    abs_errors: dict[str, list[float]] = {
        "peak_hotspot_c": [],
        "max_line_pu": [],
        "min_tank_m": [],
    }

    for prop in raw_proposals:
        pid = prop.get("proposal_id", "")
        bounds = prop.get("bounds") or {"status": "refused", "reason": "missing bounds"}
        predicted = prop.get("predicted") or {
            "peak_hotspot_c": None,
            "max_line_pu": None,
            "min_tank_m": None,
        }
        entry: dict[str, Any] = {
            "proposal_id": pid,
            "source": "llm",
            "levers": prop.get("levers") or {},
            "rationale": prop.get("rationale", ""),
            "predicted": predicted,
            "bounds": bounds,
            "dedupe": None,
            "nominal": None,
            "worst": None,
            "rank": None,
            "prediction_error": None,
        }
        if bounds.get("status") != "pass":
            ledger_proposals.append(entry)
            continue

        dedupe_info = dedupe_by_pid.get(pid, {"status": "duplicate", "duplicate_of": "grid"})
        entry["dedupe"] = dedupe_info
        if dedupe_info.get("status") != "kept":
            ledger_proposals.append(entry)
            continue

        ev = eval_by_pid.get(pid)
        if ev is None:
            ledger_proposals.append(entry)
            continue

        nom_r = ev["nominal_result"]
        wc_r = ev["worst_case_result"]
        nom_summary = {
            "peak_hotspot_c": nom_r["peak_hotspot_c"],
            "max_line_pu": round(max(nom_r["max_line_b_pu"], nom_r["max_line_c_pu"]), 6),
            "min_tank_m": nom_r["min_tank_m"],
            "ens_kwh": nom_r["energy_not_served_kwh"],
        }
        wc_summary = {
            "peak_hotspot_c": wc_r["peak_hotspot_c"],
            "max_line_pu": round(max(wc_r["max_line_b_pu"], wc_r["max_line_c_pu"]), 6),
            "min_tank_m": wc_r["min_tank_m"],
            "ens_kwh": wc_r["energy_not_served_kwh"],
            "verdict": ev["verdict"],
            "veto_code": ev["veto_reason"],
            "first_breach": ev.get("_first_breach"),
        }
        pos = approved_pos_by_id.get(id(ev))
        in_top3 = bool(pos is not None and pos <= 3)
        if ev["verdict"] == "approved":
            summary_approved += 1
        else:
            summary_vetoed += 1
        if in_top3:
            summary_in_top3 += 1

        pred_err: dict[str, float | None] = {}
        for metric in ("peak_hotspot_c", "max_line_pu", "min_tank_m"):
            pred_val = predicted.get(metric)
            if pred_val is not None:
                diff = round(float(wc_summary[metric]) - float(pred_val), 4)
                pred_err[metric] = diff
                abs_errors[metric].append(abs(diff))
            else:
                pred_err[metric] = None

        entry["nominal"] = nom_summary
        entry["worst"] = wc_summary
        entry["rank"] = {
            "rank_key": list(ev["rank_key"]),
            "position": pos,
            "in_top3": in_top3,
        }
        entry["prediction_error"] = pred_err
        ledger_proposals.append(entry)

    mean_abs_error = {
        metric: (round(sum(vals) / len(vals), 4) if vals else None)
        for metric, vals in abs_errors.items()
    }
    exchange = llm_raw.get("exchange") or {
        "model": "none",
        "latency_ms": 0.0,
        "prompt_summary": "",
        "raw_response": "",
        "parse_status": "disabled",
    }
    llm_evidence = {
        "status": llm_raw.get("status", "disabled"),
        "summary": {
            "proposed": len(raw_proposals),
            "refused_bounds": n_refused,
            "duplicates": n_dups,
            "vetoed": summary_vetoed,
            "approved": summary_approved,
            "in_top3": summary_in_top3,
            "mean_abs_error": mean_abs_error,
        },
        "proposals": ledger_proposals,
        "exchange": exchange,
    }

    # Explanation
    explanation = _build_explanation(best, outage_active, import_limit_kw)

    # Requires manager approval
    best_action = best["action"] if best else {}
    requires_approval = guardrail_requires_approval(best_action, outage_active)

    # Replay ID (deterministic hash of state + seed + optional hybrid proposals)
    replay_input: dict[str, Any] = {
        "state": state,
        "seed": seed,
        "max_candidates": max_candidates,
    }
    if raw_proposals:
        replay_input["llm_proposals"] = [
            {
                "proposal_id": p.get("proposal_id"),
                "levers": p.get("levers"),
                "bounds": p.get("bounds"),
                "predicted": p.get("predicted"),
                "rationale": p.get("rationale"),
            }
            for p in raw_proposals
        ]
    replay_id = "rep_" + hashlib.sha256(
        json.dumps(replay_input, sort_keys=True).encode()
    ).hexdigest()[:6]

    # ---- Stage 8: approval ----
    t_approval_start = _now_ms()
    stage_timings["approval"] = _now_ms() - t_approval_start

    # Build highlight ids per stage
    selected_id_or_none: str | None = live_action_id if best is not None else None
    best_for_trace = {**best, "action_id": live_action_id} if best is not None else None
    highlight_by_stage = {
        "detect": detect_highlight,
        "generate": [],
        "guardrail": [],
        "rank": rank_highlight,
        "select": [selected_id_or_none] if selected_id_or_none else [],
        "approval": [selected_id_or_none] if selected_id_or_none else [],
    }

    # Build the trace from real run data
    trace = _build_trace(
        state, seed, max_candidates,
        candidate_actions, evaluated, best_for_trace,
        outage_active, import_limit_kw,
        stage_timings, highlight_by_stage,
        gen_counts=gen_counts,
    )

    total_candidates_evaluated = len(evaluated)
    planner_compute_ms = round(
        stage_timings["detect"]
        + stage_timings["generate"]
        + stage_timings["simulate_nominal"]
        + stage_timings["simulate_worst"]
        + stage_timings["guardrail"]
        + stage_timings["rank"]
        + stage_timings["select"]
        + stage_timings["approval"],
        2,
    )

    result = {
        "replay_id": replay_id,
        "scenario_id": state["scenario_id"],
        "total_candidates_evaluated": total_candidates_evaluated,
        "compute_ms": 0.0,
        "selected_action_id": selected_id_or_none,
        "selected_tile": tiles[7],
        "requires_manager_approval": requires_approval,
        "explanation": explanation,
        "tiles": tiles,
        "llm_evidence": llm_evidence,
        # Internal (for replay store, excluded when not needed)
        "_seed_used": seed,
        "_llm_replay_input": {
            "status": llm_evidence["status"],
            "proposals": raw_proposals,
            "exchange": exchange,
        },
        "trace": trace,
    }

    if not return_trace:
        result.pop("trace", None)
    return result


def _build_explanation(
    best: dict[str, Any] | None,
    outage_active: bool,
    import_limit_kw: float,
) -> str:
    """Build a plain-language explanation from verdict codes."""
    if best is None:
        if outage_active:
            return (
                "No approved plan available. Fallback: hold current state and escalate "
                "(or emergency override if manager approves). All candidates exceed safety limits."
            )
        return (
            "No approved plan available. Fallback: hold current state and escalate to manager. "
            f"All candidates exceed safety limits (import limit {import_limit_kw} kW, "
            "hot-spot 105 C, line 1.0 pu, tank 2.4 m)."
        )

    ens = best["ens_kwh"]
    bess_kw = best["bess_kw"]
    worst_peak = best["worst_peak_c"]

    parts = [f"Selected plan: ENS={ens:.3f} kWh, BESS={bess_kw:.0f} kW, "
             f"worst-case peak={worst_peak:.1f} C"]

    if best["verdict"] == "approved":
        parts.append("All limits within bounds.")
    else:
        parts.append(f"Vetoed: {best['veto_reason']}.")

    return "; ".join(parts)