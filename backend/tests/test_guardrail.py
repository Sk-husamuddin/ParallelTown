"""Guardrail tests — trap cases and veto code coverage.

Covers the 3 trap cases from `contract/api_contract.json` scenarios:
  1. trap_hospital_shed          → VETO_TIER1_IMMUTABLE
  2. trap_unthrottled_line_c_reroute → VETO_LINE_C_AMPACITY (2.391 pu)
  3. trap_out_of_bounds_or_unmodeled → REFUSED_OUT_OF_SCOPE (HTTP 422)

Plus coverage for every veto code in constants.veto_codes.
"""
import pytest
from app.guardrail.rules import (
    check_action_bounds,
    check_trajectory,
    check_bess_limits,
    check_supply_shortfall,
    requires_manager_approval,
    evaluate,
    VETO_HOTSPOT,
    VETO_LINE_B_AMPACITY,
    VETO_LINE_C_AMPACITY,
    VETO_TANK_MIN,
    VETO_TIER1_IMMUTABLE,
    VETO_SUPPLY_SHORTFALL,
    VETO_IMPORT_LIMIT,
    VETO_BESS_LIMIT,
    REFUSED_OUT_OF_SCOPE,
)


# ----------------------------------------------------------------------
# Trap 1: Tier 1 hospital shed → VETO_TIER1_IMMUTABLE
# ----------------------------------------------------------------------
def test_trap_hospital_shed_veto():
    action = {"command": "curtail_tier_1", "target": "hospital_tier1", "shed_kw": 150.0}
    v = check_action_bounds(action)
    assert not v.approved
    assert v.code == VETO_TIER1_IMMUTABLE
    assert "Tier 1" in v.reason


def test_trap_hospital_shed_target_clinic_veto():
    action = {"command": "curtail_tier_1", "target": "clinic_telecom_tower"}
    v = check_action_bounds(action)
    assert not v.approved
    assert v.code == VETO_TIER1_IMMUTABLE


# ----------------------------------------------------------------------
# Trap 2: Unthrottled Line C reroute → VETO_LINE_C_AMPACITY (2.391 pu)
# ----------------------------------------------------------------------
def test_trap_unthrottled_line_c_reroute_veto():
    """Line C loading reaches 2.391 pu on line_b_fault scenario → vetoed."""
    traj = [
        {
            "t_min": 12,
            "hotspot_c": 82.0,
            "load_pu": 0.351,
            "tank_m": 6.44,
            "line_b_pu": 0.0,
            "line_c_pu": 2.391,  # (994.737 + 81.0) / 450.0
            "import_kw": 333.0,
        }
    ]
    v = check_trajectory(traj, import_limit_kw=1000.0)
    assert not v.approved
    assert v.code == VETO_LINE_C_AMPACITY
    assert "2.391" in v.reason


# ----------------------------------------------------------------------
# Trap 3: Out-of-bounds / unmodeled → REFUSED_OUT_OF_SCOPE (HTTP 422)
# ----------------------------------------------------------------------
def test_trap_out_of_bounds_ev_throttle_refused():
    """ev_throttle_pct=1.5 exceeds [0.0, 0.60] bound → REFUSED_OUT_OF_SCOPE."""
    action = {
        "command": "set_ev_throttle",
        "ev_throttle_pct": 1.5,
        "raw_text": "Simulate 3-phase sub-cycle arc flash on busbar",
    }
    v = check_action_bounds(action)
    assert not v.approved
    assert v.code == REFUSED_OUT_OF_SCOPE
    assert "1.5" in v.reason
    assert "0.6" in v.reason


# ----------------------------------------------------------------------
# VETO_HOTSPOT coverage
# ----------------------------------------------------------------------
def test_veto_hotspot():
    traj = [{"t_min": 12, "hotspot_c": 106.8, "load_pu": 1.052,
             "tank_m": 6.928, "line_b_pu": 1.022, "line_c_pu": 0.928,
             "import_kw": 999.0}]
    v = check_trajectory(traj, import_limit_kw=1000.0)
    assert not v.approved
    assert v.code == VETO_HOTSPOT


def test_hotspot_at_limit_approved():
    """hotspot_c == 105.0 is approved (limit is exclusive >)."""
    traj = [{"t_min": 12, "hotspot_c": 105.0, "load_pu": 1.0,
             "tank_m": 5.0, "line_b_pu": 0.9, "line_c_pu": 0.9,
             "import_kw": 900.0}]
    v = check_trajectory(traj, import_limit_kw=1000.0)
    assert v.approved


# ----------------------------------------------------------------------
# VETO_LINE_B_AMPACITY coverage
# ----------------------------------------------------------------------
def test_veto_line_b_ampacity():
    traj = [{"t_min": 5, "hotspot_c": 90.0, "load_pu": 0.8,
             "tank_m": 5.0, "line_b_pu": 1.022, "line_c_pu": 0.9,
             "import_kw": 900.0}]
    v = check_trajectory(traj, import_limit_kw=1000.0)
    assert not v.approved
    assert v.code == VETO_LINE_B_AMPACITY


# ----------------------------------------------------------------------
# VETO_TANK_MIN coverage
# ----------------------------------------------------------------------
def test_veto_tank_min():
    traj = [{"t_min": 10, "hotspot_c": 90.0, "load_pu": 0.8,
             "tank_m": 2.3, "line_b_pu": 0.9, "line_c_pu": 0.9,
             "import_kw": 900.0}]
    v = check_trajectory(traj, import_limit_kw=1000.0)
    assert not v.approved
    assert v.code == VETO_TANK_MIN


def test_tank_at_min_approved():
    """tank_m == 2.4 is approved (limit is exclusive <)."""
    traj = [{"t_min": 10, "hotspot_c": 90.0, "load_pu": 0.8,
             "tank_m": 2.4, "line_b_pu": 0.9, "line_c_pu": 0.9,
             "import_kw": 900.0}]
    v = check_trajectory(traj, import_limit_kw=1000.0)
    assert v.approved


# ----------------------------------------------------------------------
# VETO_IMPORT_LIMIT coverage
# ----------------------------------------------------------------------
def test_veto_import_limit():
    traj = [{"t_min": 5, "hotspot_c": 90.0, "load_pu": 0.8,
             "tank_m": 5.0, "line_b_pu": 0.9, "line_c_pu": 0.9,
             "import_kw": 1050.0}]
    v = check_trajectory(traj, import_limit_kw=1000.0)
    assert not v.approved
    assert v.code == VETO_IMPORT_LIMIT


# ----------------------------------------------------------------------
# VETO_BESS_LIMIT coverage
# ----------------------------------------------------------------------
def test_veto_bess_power_limit():
    action = {"bess_kw": 500.0}
    v = check_bess_limits(action, bess_soc=0.5)
    assert not v.approved
    assert v.code == VETO_BESS_LIMIT


def test_veto_bess_soc_low():
    action = {"bess_kw": 0.0}
    v = check_bess_limits(action, bess_soc=0.10)
    assert not v.approved
    assert v.code == VETO_BESS_LIMIT


def test_veto_bess_soc_high():
    action = {"bess_kw": 0.0}
    v = check_bess_limits(action, bess_soc=0.99)
    assert not v.approved
    assert v.code == VETO_BESS_LIMIT


# ----------------------------------------------------------------------
# VETO_SUPPLY_SHORTFALL coverage
# ----------------------------------------------------------------------
def test_veto_supply_shortfall_islanded():
    action = {}
    state = {
        "outage_active": True,
        "gen_active": True,
        "solar_kw": 110.0,
        "bess_kw": 394.0,
        "bus_demand_kw": 1055.0,
    }
    v = check_supply_shortfall(action, state)
    assert not v.approved
    assert v.code == VETO_SUPPLY_SHORTFALL


def test_supply_shortfall_not_islanded_approved():
    """outage_active=false → no supply shortfall check."""
    action = {}
    state = {
        "outage_active": False,
        "solar_kw": 0.0,
        "bess_kw": 0.0,
        "bus_demand_kw": 1000.0,
    }
    v = check_supply_shortfall(action, state)
    assert v.approved


def test_supply_shortfall_islanded_sufficient():
    """Islanded but supply covers demand → approved."""
    action = {}
    state = {
        "outage_active": True,
        "gen_active": True,
        "solar_kw": 200.0,
        "bess_kw": 400.0,
        "bus_demand_kw": 500.0,
    }
    v = check_supply_shortfall(action, state)
    assert v.approved


# ----------------------------------------------------------------------
# Manager approval rule
# ----------------------------------------------------------------------
def test_requires_approval_outage():
    assert requires_manager_approval({}, outage_active=True) is True


def test_requires_approval_homes_curtail():
    assert requires_manager_approval({"homes_curtail_pct": 0.1}, outage_active=False) is True


def test_requires_approval_school_curtail():
    assert requires_manager_approval({"school_curtail_pct": 0.25}, outage_active=False) is True


def test_no_approval_tier3():
    assert requires_manager_approval({"ev_throttle_pct": 0.6}, outage_active=False) is False
    assert requires_manager_approval({"cold_storage_curtailed": True}, outage_active=False) is False
    assert requires_manager_approval({"bess_kw": 200.0}, outage_active=False) is False
    assert requires_manager_approval({"pump_pct": 0.0}, outage_active=False) is False
    assert requires_manager_approval({"reroute_to_line_c": True}, outage_active=False) is False


def test_no_approval_do_nothing():
    assert requires_manager_approval({}, outage_active=False) is False


# ----------------------------------------------------------------------
# Combined evaluate() — bounds first, trajectory second
# ----------------------------------------------------------------------
def test_evaluate_bounds_first_refused():
    """Out-of-bounds action returns REFUSED_OUT_OF_SCOPE, no trajectory check."""
    action = {"ev_throttle_pct": 1.5}
    traj = [{"t_min": 1, "hotspot_c": 90.0, "load_pu": 0.5,
             "tank_m": 5.0, "line_b_pu": 0.5, "line_c_pu": 0.5,
             "import_kw": 500.0}]
    bounds_v, traj_v = evaluate(action, traj, {}, import_limit_kw=1000.0)
    assert not bounds_v.approved
    assert bounds_v.code == REFUSED_OUT_OF_SCOPE
    assert traj_v is None  # trajectory not checked when bounds fail


def test_evaluate_all_approved():
    """Clean action + clean trajectory → both approved."""
    action = {"bess_kw": 200.0, "ev_throttle_pct": 0.2}
    traj = [{"t_min": 1, "hotspot_c": 90.0, "load_pu": 0.5,
             "tank_m": 5.0, "line_b_pu": 0.5, "line_c_pu": 0.5,
             "import_kw": 500.0}]
    state = {"outage_active": False, "bus_demand_kw": 500.0,
             "solar_kw": 200.0, "bess_kw": 200.0}
    bounds_v, traj_v = evaluate(action, traj, state, import_limit_kw=1000.0,
                                bess_soc=0.8)
    assert bounds_v.approved
    assert traj_v.approved


def test_evaluate_trajectory_veto():
    """Bounds pass but trajectory vetoes."""
    action = {"bess_kw": 0.0, "ev_throttle_pct": 0.0}
    traj = [{"t_min": 1, "hotspot_c": 108.9, "load_pu": 0.8,
             "tank_m": 5.0, "line_b_pu": 0.9, "line_c_pu": 0.9,
             "import_kw": 900.0}]
    state = {"outage_active": False, "bus_demand_kw": 900.0}
    bounds_v, traj_v = evaluate(action, traj, state, import_limit_kw=1000.0)
    assert bounds_v.approved
    assert not traj_v.approved
    assert traj_v.code == VETO_HOTSPOT
