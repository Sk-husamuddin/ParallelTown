"""Scenario generator for POST /scenarios/generate.

Generates boundary-seeking compound scenarios (for example storm + line fault
+ low tank at dusk), seeded and deterministic.  Every generated scenario is run
through the SAME engine, guardrail and planner as /plan; the response contains
the scenario, the best plan, and why.  Total runtime is limited so one call
stays under ~3 s.
"""

from __future__ import annotations

import random
import time
from typing import Any

from app.engine.sim import Engine
from app.planner import build_tiles, DEFAULT_CANDIDATES


# Base scenario blocks taken from the contract (so every generated scenario is
# a real scenario block the engine can simulate).
BASE_SCENARIOS = [
    "baseline",
    "heatwave",
    "storm",
    "blackout",
    "line_b_fault",
]

# Compound scenario templates: mutate a base scenario toward a boundary.
COMPOUND_TEMPLATES = [
    {"name": "storm + line fault + low tank at dusk",
     "base": "storm",
     "mutations": {"line_b_fault": True, "tank_m": 2.5, "start_hour": 18.0, "storm_intensity": 0.8}},
    {"name": "heatwave + demand spike + low bess",
     "base": "heatwave",
     "mutations": {"ev_raw_kw": 520.0, "bess_soc": 0.20, "ambient_c": 46.0}},
    {"name": "blackout + night + empty bess",
     "base": "blackout",
     "mutations": {"start_hour": 22.0, "bess_soc": 0.16, "solar_kw": 0.0}},
    {"name": "line b fault + reroute overload",
     "base": "line_b_fault",
     "mutations": {"ev_raw_kw": 460.0, "homes_kw": 280.0}},
    {"name": "storm + outage + pump restriction",
     "base": "storm",
     "mutations": {"outage_active": True, "gen_active": True, "intake_restricted": True}},
]


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


def generate_scenario_block(rng: random.Random, index: int) -> dict[str, Any]:
    """Generate one boundary-seeking compound scenario block.

    Picks a base scenario from the contract, then applies boundary-biased
    mutations that push parameters toward the nearest breach limits.
    """
    template = COMPOUND_TEMPLATES[index % len(COMPOUND_TEMPLATES)]
    base_id = template["base"]

    # Pull the base parameters from the contract scenarios.
    import json, pathlib
    contract_path = pathlib.Path(__file__).resolve().parents[2] / "contract" / "api_contract.json"
    contract = json.loads(contract_path.read_text())
    base_params = None
    for s in contract["scenarios"]:
        if s["scenario_id"] == base_id:
            base_params = dict(s["parameters"])
            break
    if base_params is None:
        base_params = {}

    # Apply the template's boundary mutations.
    params = dict(base_params)
    for key, val in template["mutations"].items():
        if key == "storm_intensity":
            params[key] = _clamp(val, 0.0, 1.0)
        elif key == "ambient_c":
            params[key] = _clamp(val, 15.0, 52.0)
        elif key == "tank_m":
            params[key] = _clamp(val, 0.0, 8.0)
        elif key == "bess_soc":
            params[key] = _clamp(val, 0.15, 0.95)
        elif key == "start_hour":
            params[key] = _clamp(val, 0.0, 23.99)
        elif key == "ev_raw_kw":
            params[key] = _clamp(val, 0.0, 600.0)
        elif key == "homes_kw":
            params[key] = _clamp(val, 0.0, 300.0)
        elif key == "solar_kw":
            params[key] = _clamp(val, 0.0, 300.0)
        elif key in ("outage_active", "gen_active", "line_b_fault", "intake_restricted"):
            params[key] = bool(val)
        else:
            params[key] = val

    # With boundary_bias, nudge one parameter further toward a breach.
    if rng.random() < 0.7:
        nudge_key = rng.choice(["ambient_c", "storm_intensity", "bess_soc", "tank_m"])
        if nudge_key == "ambient_c":
            params[nudge_key] = _clamp(params.get(nudge_key, 32.0) + rng.uniform(0, 6), 15.0, 52.0)
        elif nudge_key == "storm_intensity":
            params[nudge_key] = _clamp(params.get(nudge_key, 0.0) + rng.uniform(0, 0.3), 0.0, 1.0)
        elif nudge_key == "bess_soc":
            params[nudge_key] = _clamp(params.get(nudge_key, 0.5) - rng.uniform(0, 0.2), 0.15, 0.95)
        elif nudge_key == "tank_m":
            params[nudge_key] = _clamp(params.get(nudge_key, 5.0) - rng.uniform(0, 1.5), 0.0, 8.0)

    params["start_hour"] = round(params.get("start_hour", 14.0), 2)
    params["storm_intensity"] = round(params.get("storm_intensity", 0.0), 2)
    params["ambient_c"] = round(params.get("ambient_c", 32.0), 1)

    return {
        "scenario_id": f"gen_{index:03d}",
        "category": "Generated Compound",
        "name": template["name"],
        "parameters": params,
    }


def evaluate_scenario(params: dict[str, Any], seed: int, max_candidates: int) -> dict[str, Any]:
    """Run one generated scenario through engine + planner, return best plan + why."""
    eng = Engine("generated", params)
    state = eng.snapshot()
    state["scenario_id"] = params.get("scenario_id", "gen")

    result = build_tiles(state, seed=seed, max_candidates=max_candidates, return_trace=False)

    best = result["selected_tile"]
    return {
        "selected_action_id": result["selected_action_id"],
        "selected_tile": best,
        "requires_manager_approval": result["requires_manager_approval"],
        "explanation": result["explanation"],
        "total_candidates_evaluated": result["total_candidates_evaluated"],
        "compute_ms": result["compute_ms"],
    }


def generate(
    count: int = 10,
    boundary_bias: float = 0.85,
    seed: int = 42,
    max_candidates: int = DEFAULT_CANDIDATES,
    time_limit_s: float = 3.0,
) -> dict[str, Any]:
    """Generate `count` boundary-seeking compound scenarios.

    Each scenario is run through the same engine + guardrail + planner as /plan.
    Returns {generated, action_needed_count, robust_plan_rate, unsolvable_count}.
    Stops early if time_limit_s would be exceeded.
    """
    rng = random.Random(seed)
    generated = []
    action_needed = 0
    unsolvable = 0
    t0 = time.perf_counter()

    for i in range(count):
        # Respect the time budget (~3 s per call).
        if time.perf_counter() - t0 > time_limit_s:
            break

        scenario = generate_scenario_block(rng, i)
        try:
            eval_result = evaluate_scenario(scenario["parameters"], seed, max_candidates)
        except Exception:
            # A scenario that can't even be simulated is unsolvable.
            unsolvable += 1
            generated.append({
                "scenario": scenario,
                "best_plan": None,
                "why": "Scenario could not be simulated (unsolvable).",
                "error": True,
            })
            continue

        best = eval_result["selected_tile"]
        needs_action = best is not None and best.get("verdict") == "approved"
        if needs_action:
            action_needed += 1
        if best is None or best.get("verdict") != "approved":
            unsolvable += 1

        why = eval_result["explanation"] or "No approved plan found."
        generated.append({
            "scenario": scenario,
            "best_plan": best,
            "why": why,
            "requires_manager_approval": eval_result["requires_manager_approval"],
            "compute_ms": eval_result["compute_ms"],
        })

    robust_plan_rate = (action_needed / len(generated)) if generated else 0.0

    return {
        "generated": generated,
        "action_needed_count": action_needed,
        "robust_plan_rate": round(robust_plan_rate, 2),
        "unsolvable_count": unsolvable,
    }
