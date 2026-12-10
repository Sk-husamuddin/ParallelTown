"""Storage, tank, BESS, generator fuel, and aging model.

Pure functions — no globals, no state. All formulas match
`contract/api_contract.json` section "formulas".
"""

# BESS constants (from contract constants.bess)
BESS_ENERGY_KWH = 1000.0
BESS_ETA = 0.96

# Tank constants (from contract constants.tank)
TANK_AREA_M2 = 25.0
TANK_Q_PUMP_MAX_M3S = 0.10
TANK_Q_DRAW_M3S = 0.04
TANK_MAX_M = 8.0      # physical tank height — overflow spills above this
TANK_MIN_M = 2.4      # operational guardrail (veto below), not a physical stop

# Generator constants (from contract constants.generator)
GEN_FUEL_START_H = 8.0
GEN_BURN_H_PER_SIM_H = 1.0

# Aging reference (IEC 60076-7)
AGING_REF_HOTSPOT_C = 98.0


def step_tank(
    h: float, pump_pct: float, dt_s: float, max_m: float = TANK_MAX_M
) -> float:
    """Water tank level (m) after dt_s seconds.

    dh/dt = (pump_pct * 0.10 - 0.04) / 25.0  m/s

    Draw is 0.04 m3/s only when pump is paused? No — per contract:
    tank_dynamics: dh/dt = (pump_pct*0.10 - 0.04)/25.0 m/s (draw only 0.04 if pump paused).
    The 0.04 draw is always present; pump adds 0.10 * pump_pct.

    The tank is clamped to [0, max_m]: above max_m the excess spills
    (overflow), below 0 the draw stops (tank empty). Matches contract
    constants.tank (max_m = 8.0).

    Matches contract formulas.tank_dynamics plus the physical tank bounds.
    """
    new_h = h + (pump_pct * 0.10 - 0.04) / TANK_AREA_M2 * dt_s
    return min(max(new_h, 0.0), max_m)


def step_soc(soc: float, bess_kw: float, dt_h: float) -> float:
    """BESS state of charge after dt_h hours.

    dSoC = -(bess_kw * dt_h) / (1000 * 0.96)

    Positive bess_kw = discharge (lowers SoC). Negative = charge.

    Matches contract formulas.bess_soc.
    """
    return soc - bess_kw * dt_h / (BESS_ENERGY_KWH * BESS_ETA)


def step_fuel(h: float, gen_active: bool, dt_h: float) -> float:
    """Generator fuel hours remaining after dt_h hours.

    Burns 1.0 h per sim hour while gen_active == true.

    Matches contract formulas.generator.
    """
    return h - dt_h if gen_active else h


def aging_factor(hotspot_c: float) -> float:
    """Insulation relative aging rate (IEC 60076-7).

    2 ** ((hotspot_c - 98.0) / 6.0)

    Matches contract formulas.aging_factor.
    """
    return 2.0 ** ((hotspot_c - AGING_REF_HOTSPOT_C) / 6.0)
