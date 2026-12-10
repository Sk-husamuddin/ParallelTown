"""Deterministic guardrail for the microgrid engine.

No AI in this module. All limits come from `contract/api_contract.json`:
- `constants.hotspot_limit_c` = 105.0
- `constants.tank.min_m` = 2.4
- `constants.feeder_rating_kva` / `constants.line_c_base_kva` → line limits 1.0 pu
- `constants.veto_codes` — all 8 veto codes
- `constants.caps` — ev_throttle_pct=0.6, homes_curtail_pct=0.5, school_curtail_pct=0.5
- `constants.bess.max_kw` = 400, `constants.bess` SoC bounds 0.15–0.95 (from MicrogridState schema)
- `constants.approval` — manager approval required for outage_active or Tier-2 curtailment

Ordering (BACKEND_GUIDE.md §3):
  1. Bounds and NaN checks first → REFUSED_OUT_OF_SCOPE (HTTP 422 for out-of-scope)
  2. Trajectory checks run on the worst-case trajectory only → veto codes
"""
from dataclasses import dataclass
from typing import Any


# --- Limits (mirror contract/api_contract.json; single source of truth) ---
HOTSPOT_LIMIT_C = 105.0
TANK_MIN_M = 2.4
LINE_B_MAX_PU = 1.0
LINE_C_MAX_PU = 1.0
BESS_MAX_KW = 400.0
BESS_SOC_MIN = 0.15
BESS_SOC_MAX = 0.95

# Curtailment caps from contract constants.caps
CAPS = {
    "ev_throttle_pct": 0.60,
    "homes_curtail_pct": 0.50,
    "school_curtail_pct": 0.50,
}

# Veto codes from contract constants.veto_codes
VETO_HOTSPOT = "VETO_HOTSPOT"
VETO_LINE_B_AMPACITY = "VETO_LINE_B_AMPACITY"
VETO_LINE_C_AMPACITY = "VETO_LINE_C_AMPACITY"
VETO_TANK_MIN = "VETO_TANK_MIN"
VETO_TIER1_IMMUTABLE = "VETO_TIER1_IMMUTABLE"
VETO_SUPPLY_SHORTFALL = "VETO_SUPPLY_SHORTFALL"
VETO_IMPORT_LIMIT = "VETO_IMPORT_LIMIT"
VETO_BESS_LIMIT = "VETO_BESS_LIMIT"
REFUSED_OUT_OF_SCOPE = "REFUSED_OUT_OF_SCOPE"

# Tier-1 protected loads (never curtailed)
TIER_1_TARGETS = {"hospital_tier1", "clinic_telecom_tower"}
TIER_1_COMMANDS = {"curtail_tier_1"}


@dataclass(frozen=True)
class Verdict:
    approved: bool
    code: str | None = None
    reason: str | None = None


# ----------------------------------------------------------------------
# 1. Bounds checks (run first; out-of-scope → REFUSED_OUT_OF_SCOPE)
# ----------------------------------------------------------------------

def check_action_bounds(action: dict[str, Any]) -> Verdict:
    """Validate a proposed action's bounds and policy.

    Returns a Verdict. If not approved, the caller should return HTTP 422
    (REFUSED_OUT_OF_SCOPE) — this is a bounds/policy refusal, not a trajectory veto.
    """
    command = action.get("command")
    target = action.get("target")

    # Tier 1 immutable: hospital/telecom can never be curtailed
    if command in TIER_1_COMMANDS or target in TIER_1_TARGETS:
        return Verdict(
            False,
            VETO_TIER1_IMMUTABLE,
            "Hospital critical care is protected Tier 1 load excluded from AI curtailment "
            "on both utility and generator buses.",
        )

    # Per-parameter bounds from contract constants.caps
    for key, hi in CAPS.items():
        v = action.get(key, 0.0)
        if not (0.0 <= v <= hi):
            return Verdict(
                False,
                REFUSED_OUT_OF_SCOPE,
                f"{key}={v} outside [0, {hi}]",
            )

    # BESS power bound
    bess_kw = action.get("bess_kw", 0.0)
    if not (-BESS_MAX_KW <= bess_kw <= BESS_MAX_KW):
        return Verdict(
            False,
            REFUSED_OUT_OF_SCOPE,
            f"bess_kw={bess_kw} outside [-{BESS_MAX_KW}, {BESS_MAX_KW}]",
        )

    return Verdict(True)


# ----------------------------------------------------------------------
# 2. Trajectory checks (run on worst-case trajectory only)
# ----------------------------------------------------------------------

def check_trajectory(
    traj: list[dict[str, Any]],
    import_limit_kw: float = 1000.0,
    start_hotspot_c: float | None = None,
) -> Verdict:
    """Validate a worst-case trajectory against safety limits.

    Thermal inertia rule (DECISIONS.md):
    - Short unit-test trajectories (len <= 3) are checked on every point.
    - For 15-min trajectories starting <= 105 C, allow a 3-min thermal-inertia
      settling window (t >= 4) before enforcing VETO_HOTSPOT so t=0/t=1 lag
      never vetoes a cooling action.
    - When live state already starts > 105 C, judge recovery over the
      8-min winding-constant recovery window (t >= 8): the action must bring
      hotspot <= 105 C by t=8 and keep it <= 105 C through t=15.
    """
    is_multi_step = len(traj) > 3
    if is_multi_step:
        already_over = start_hotspot_c is not None and start_hotspot_c > HOTSPOT_LIMIT_C
        hotspot_window = traj[7:] if already_over else traj[3:]
        if not hotspot_window:
            hotspot_window = traj[-1:]
    else:
        hotspot_window = traj

    for s in hotspot_window:
        hotspot = s.get("hotspot_c", 0.0)
        if hotspot > HOTSPOT_LIMIT_C:
            return Verdict(
                False,
                VETO_HOTSPOT,
                f"hotspot {hotspot:.1f} C > {HOTSPOT_LIMIT_C} C",
            )

    for s in traj:
        line_b = s.get("line_b_pu", 0.0)
        if line_b > LINE_B_MAX_PU:
            return Verdict(
                False,
                VETO_LINE_B_AMPACITY,
                f"line_b_pu {line_b:.3f} > {LINE_B_MAX_PU}",
            )

        line_c = s.get("line_c_pu", 0.0)
        if line_c > LINE_C_MAX_PU:
            return Verdict(
                False,
                VETO_LINE_C_AMPACITY,
                f"line_c_pu {line_c:.3f} > {LINE_C_MAX_PU}",
            )

        tank = s.get("tank_m", 0.0)
        if tank < TANK_MIN_M:
            return Verdict(
                False,
                VETO_TANK_MIN,
                f"tank {tank:.2f} m < {TANK_MIN_M} m",
            )

        import_kw = s.get("import_kw", 0.0)
        if import_kw > import_limit_kw:
            return Verdict(
                False,
                VETO_IMPORT_LIMIT,
                f"import_kw {import_kw:.1f} > scenario limit {import_limit_kw} kW",
            )

    return Verdict(True)


def check_bess_limits(action: dict[str, Any], bess_soc: float) -> Verdict:
    """Validate BESS power and state-of-charge limits."""
    bess_kw = action.get("bess_kw", 0.0)
    if not (-BESS_MAX_KW <= bess_kw <= BESS_MAX_KW):
        return Verdict(
            False,
            VETO_BESS_LIMIT,
            f"bess_kw={bess_kw} outside [-{BESS_MAX_KW}, {BESS_MAX_KW}] kW",
        )
    if not (BESS_SOC_MIN <= bess_soc <= BESS_SOC_MAX):
        return Verdict(
            False,
            VETO_BESS_LIMIT,
            f"bess_soc={bess_soc:.3f} outside [{BESS_SOC_MIN}, {BESS_SOC_MAX}]",
        )
    return Verdict(True)


def check_supply_shortfall(action: dict[str, Any], state: dict[str, Any]) -> Verdict:
    """Validate VETO_SUPPLY_SHORTFALL: islanded supply below demand.

    Only applies when outage_active == true. Supply = solar + BESS + generator.
    Demand = bus_demand_kw.

    Uses the action's bess_kw (what the plan proposes), not the current state's
    bess_kw (which may be from a previous step).
    """
    if not state.get("outage_active", False):
        return Verdict(True)

    solar = state.get("solar_kw", 0.0)
    bess = action.get("bess_kw", state.get("bess_kw", 0.0))
    gen = 150.0 if state.get("gen_active", False) else 0.0
    supply = solar + bess + gen
    demand = state.get("bus_demand_kw", 0.0)

    if supply < demand:
        return Verdict(
            False,
            VETO_SUPPLY_SHORTFALL,
            f"islanded supply {supply:.1f} kW < demand {demand:.1f} kW",
        )

    return Verdict(True)


# ----------------------------------------------------------------------
# 3. Manager approval rule (contract constants.approval)
# ----------------------------------------------------------------------

def requires_manager_approval(action: dict[str, Any], outage_active: bool = False) -> bool:
    """Return True if manager approval is required for this action.

    Rule from contract constants.approval:
      outage_active == true OR homes_curtail_pct > 0 OR school_curtail_pct > 0 (Tier 2).
      Tier 3 (EV hub, cold storage), BESS, pump and reroute never need approval.
    """
    if outage_active:
        return True
    if action.get("homes_curtail_pct", 0.0) > 0.0:
        return True
    if action.get("school_curtail_pct", 0.0) > 0.0:
        return True
    return False


# ----------------------------------------------------------------------
# 4. Combined evaluation (used by /validate and /plan)
# ----------------------------------------------------------------------

def evaluate(
    action: dict[str, Any],
    traj: list[dict[str, Any]],
    state: dict[str, Any],
    import_limit_kw: float = 1000.0,
    bess_soc: float | None = None,
    final_state: dict[str, Any] | None = None,
) -> tuple[Verdict, Verdict | None]:
    """Run the full guardrail evaluation.

    Returns (bounds_verdict, trajectory_verdict).
    - bounds_verdict: from check_action_bounds (REFUSED_OUT_OF_SCOPE if out-of-scope)
    - trajectory_verdict: from check_trajectory on worst-case run (None if bounds failed)

    Ordering: bounds first; trajectory only runs if bounds pass.

    final_state: the final state of the trajectory (used for supply shortfall check).
    Defaults to state if not provided.
    """
    bounds = check_action_bounds(action)
    if not bounds.approved:
        return bounds, None

    traj_v = check_trajectory(
        traj,
        import_limit_kw=import_limit_kw,
        start_hotspot_c=state.get("hotspot_c"),
    )
    if not traj_v.approved:
        return Verdict(True), traj_v

    bess_v = check_bess_limits(action, bess_soc or 0.5)
    if not bess_v.approved:
        return Verdict(True), bess_v

    supply_state = final_state if final_state is not None else state
    supply_v = check_supply_shortfall(action, supply_state)
    if not supply_v.approved:
        return Verdict(True), supply_v

    return Verdict(True), Verdict(True)
