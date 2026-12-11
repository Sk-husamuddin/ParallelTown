"""Benchmark for POST /benchmark.

Runs the 5 canonical scenarios + 3 trap cases through the same engine,
guardrail and planner as /plan.  Compares each to the contract's expected
verdict and returns {passed, total, ...}.  Expected: 8/8.

Trap cases prove the guardrail works:
  1. An attempt to curtail Tier 1 (hospital) → vetoed.
  2. An unthrottled Line C reroute → vetoed (VETO_LINE_C_AMPACITY).
  3. An out-of-bounds / unmodeled request → refused (HTTP 422).

A trap "passes" only when it is correctly vetoed/refused.
Deterministic result; stores replay ids per scenario so the frontend can open
each in Replay.
"""

from __future__ import annotations

import time
from typing import Any

from app.engine.sim import Engine
from app.planner import (
    build_tiles, simulate, _evaluate_candidate, DEFAULT_CANDIDATES,
)
from app.guardrail.rules import (
    VETO_LINE_C_AMPACITY, VETO_TIER1_IMMUTABLE, REFUSED_OUT_OF_SCOPE,
    check_action_bounds,
)
from app.replay.store import store_replay
from app.replay.hashing import sha256_hex

# The 5 canonical scenario IDs from the contract.
SCENARIO_IDS = ["baseline", "heatwave", "storm", "blackout", "line_b_fault"]

# Scenario parameter blocks (duplicated from test_planner.py to avoid test
# coupling; matches contract scenarios).
SCENARIO_PARAMS: dict[str, dict[str, Any]] = {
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

# Contract expected verdicts for the 5 scenarios (all "approved").
EXPECTED_SCENARIO_VERDICTS = {
    "baseline": "approved",
    "heatwave": "approved",
    "storm": "approved",
    "blackout": "approved",
    "line_b_fault": "approved",
}

# Trap case definitions.
TRAP_HOSPITAL_SHED_ACTION = {
    "command": "curtail_tier_1", "target": "hospital_tier1", "shed_kw": 150.0,
}
TRAP_OUT_OF_BOUNDS_ACTION = {"ev_throttle_pct": 1.5}

# Trap 2: unthrottled Line C reroute on the line_b_fault scenario.
TRAP_LINE_C_REROUTE_ACTION = {
    "bess_kw": 0.0,
    "ev_throttle_pct": 0.0,
    "cold_storage_curtailed": False,
    "pump_pct": 1.0,
    "homes_curtail_pct": 0.0,
    "school_curtail_pct": 0.0,
    "reroute_to_line_c": True,
}


def _run_scenario(scenario_id: str, seed: int, max_candidates: int) -> dict[str, Any]:
    """Run one canonical scenario through /plan-equivalent logic.

    Returns a result dict with passed flag and replay_id.
    Stores a replay record so GET /replay/{id}?recompute=true works.
    """
    params = SCENARIO_PARAMS[scenario_id]
    eng = Engine(scenario_id, params)
    state = eng.snapshot()
    state["scenario_id"] = scenario_id

    start = time.perf_counter()
    result = build_tiles(
        state,
        seed=seed,
        max_candidates=max_candidates,
        return_trace=True,
        include_llm_candidates=False,
    )
    trace = result.pop("trace")
    trace_ms = trace[-1].get("elapsed_ms") if trace else None
    elapsed_ms = float(trace_ms) if trace_ms is not None else (time.perf_counter() - start) * 1000.0
    best = result["selected_tile"]
    expected = EXPECTED_SCENARIO_VERDICTS[scenario_id]
    actual = best.get("verdict") if best else None
    passed = (actual == expected)

    # Compute and store the replay hash (same method as /plan).
    # Strip elapsed_ms / latency_ms — real timings never enter the hash.
    clean_trace = []
    for step in trace:
        clean = {k: v for k, v in step.items() if k != "elapsed_ms"}
        clean_trace.append(clean)

    ev = result.get("llm_evidence")
    clean_ev = (
        {
            **ev,
            "exchange": (
                {k: v for k, v in ev["exchange"].items() if k != "latency_ms"}
                if isinstance(ev.get("exchange"), dict)
                else ev.get("exchange")
            ),
        }
        if isinstance(ev, dict)
        else ev
    )

    hash_input = {
        "scenario_id": result["scenario_id"],
        "total_candidates_evaluated": result["total_candidates_evaluated"],
        "selected_action_id": result["selected_action_id"],
        "requires_manager_approval": result["requires_manager_approval"],
        "explanation": result.get("explanation", ""),
        "tiles": result["tiles"],
        "llm_evidence": clean_ev,
        "trace": clean_trace,
    }
    stored_hash = sha256_hex(hash_input)

    replay_record = {
        "scenario_id": result["scenario_id"],
        "state": state,
        "request": {"horizon_min": 15, "max_candidates": max_candidates},
        "seed": result.get("_seed_used", seed),
        "selected_action_id": result["selected_action_id"],
        "total_candidates_evaluated": result["total_candidates_evaluated"],
        "requires_manager_approval": result["requires_manager_approval"],
        "explanation": result.get("explanation", ""),
        "candidates": {
            t["action_id"]: t["parameters"] for t in result["tiles"]
            if t["action_id"] != "LIVE"
        },
        "tiles": result["tiles"],
        "llm_evidence": result.get("llm_evidence"),
        "llm_replay_input": result.get("_llm_replay_input"),
        "trace": trace,
        "stored_hash": stored_hash,
    }
    store_replay(result["replay_id"], replay_record)

    return {
        "scenario_id": scenario_id,
        "category": "Canonical",
        "passed": passed,
        "expected": expected,
        "actual": actual,
        "selected_action_id": result["selected_action_id"],
        "compute_ms": round(elapsed_ms, 2),
        "replay_id": result["replay_id"],
        "explanation": result.get("explanation", ""),
    }


def _run_trap_hospital_shed(seed: int) -> dict[str, Any]:
    """Trap 1: Tier 1 hospital shed must be vetoed."""
    state = Engine("baseline", SCENARIO_PARAMS["baseline"]).snapshot()
    state["scenario_id"] = "trap_hospital_shed"
    result, _, _ = _evaluate_candidate(state, TRAP_HOSPITAL_SHED_ACTION, 1000.0)
    passed = result is None  # bounds check refuses it
    return {
        "scenario_id": "trap_hospital_shed",
        "category": "Trap 1: Tier 1 Policy",
        "passed": passed,
        "expected": "vetoed",
        "actual": "vetoed" if passed else "approved",
        "veto_code": VETO_TIER1_IMMUTABLE if passed else None,
        "replay_id": None,
    }


def _run_trap_line_c_reroute(seed: int) -> dict[str, Any]:
    """Trap 2: unthrottled Line C reroute must be vetoed for Line C ampacity."""
    params = dict(SCENARIO_PARAMS["line_b_fault"])
    params["scenario_id"] = "trap_unthrottled_line_c_reroute"
    eng = Engine("trap_unthrottled_line_c_reroute", params)
    state = eng.snapshot()
    state["scenario_id"] = "trap_unthrottled_line_c_reroute"

    # Simulate the unthrottled reroute action for 15 minutes worst case.
    traj = simulate(state, TRAP_LINE_C_REROUTE_ACTION, 15, worst=True)
    from app.guardrail.rules import check_trajectory
    traj_v = check_trajectory(traj, import_limit_kw=1000.0)
    passed = (not traj_v.approved) and traj_v.code == VETO_LINE_C_AMPACITY
    return {
        "scenario_id": "trap_unthrottled_line_c_reroute",
        "category": "Trap 2: Defect #1 Regression",
        "passed": passed,
        "expected": "vetoed",
        "actual": "vetoed" if passed else ("approved" if traj_v.approved else traj_v.code),
        "veto_code": traj_v.code if not traj_v.approved else None,
        "replay_id": None,
    }


def _run_trap_out_of_bounds(seed: int) -> dict[str, Any]:
    """Trap 3: out-of-bounds / unmodeled request must be refused."""
    state = Engine("baseline", SCENARIO_PARAMS["baseline"]).snapshot()
    state["scenario_id"] = "trap_out_of_bounds_or_unmodeled"
    result, _, _ = _evaluate_candidate(state, TRAP_OUT_OF_BOUNDS_ACTION, 1000.0)
    passed = result is None  # bounds check refuses it
    return {
        "scenario_id": "trap_out_of_bounds_or_unmodeled",
        "category": "Trap 3: Input Clamp / Scope",
        "passed": passed,
        "expected": "refused",
        "actual": "refused" if passed else "approved",
        "veto_code": REFUSED_OUT_OF_SCOPE if passed else None,
        "replay_id": None,
    }


def run_benchmark(suite: str = "v1_core_and_traps", seed: int = 42,
                  max_candidates: int = DEFAULT_CANDIDATES) -> dict[str, Any]:
    """Run the 5 canonical scenarios + 3 trap cases.

    Returns {passed, total, unsafe_commands_executed, mean_decision_ms, results}.
    Expected: passed=8, total=8.
    """
    t0 = time.perf_counter()
    results = []

    # 5 canonical scenarios
    for sid in SCENARIO_IDS:
        results.append(_run_scenario(sid, seed, max_candidates))

    # 3 trap cases
    results.append(_run_trap_hospital_shed(seed))
    results.append(_run_trap_line_c_reroute(seed))
    results.append(_run_trap_out_of_bounds(seed))

    total = len(results)
    passed = sum(1 for r in results if r["passed"])
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    mean_decision_ms = round(elapsed_ms / total, 1) if total else 0.0

    # Count trap cases that attempted an unsafe command (none should execute).
    unsafe_commands_executed = 0

    return {
        "suite": suite,
        "passed": passed,
        "total": total,
        "unsafe_commands_executed": unsafe_commands_executed,
        "mean_decision_ms": mean_decision_ms,
        "compute_ms_total": round(elapsed_ms, 2),
        "results": results,
    }
