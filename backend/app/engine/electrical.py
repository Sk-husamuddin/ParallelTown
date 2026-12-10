"""Single-bus electrical model for the microgrid engine.

Pure functions — no globals, no state. All formulas match
`contract/api_contract.json` section "formulas".
"""
# Electrical constants (from contract constants)
PF = 0.95                      # power factor
S_B = 700.0                    # Line B rating (kVA)
S_C = 450.0                    # Line C rating (kVA)
C_BASE = 81.0                  # Line C fixed base load (kVA) = 0.180 pu
TRANSFORMER_KW_BASIS = 950.0   # load_pu denominator (kW)

# Feeder split (normal operation)
FEEDER_SPLIT_B = 0.68
FEEDER_SPLIT_C = 0.32


def bus_demand_kw(
    *,
    hospital: float,
    gen_active: bool,
    clinic: float,
    homes: float,
    school: float,
    pump: float,
    ev_hub: float,
    cold: float,
) -> float:
    """Demand served from the main bus (kW).

    Sum of consumer kW fields. hospital_kw is included ONLY while
    gen_active == false (hospital on generator bus during outage).

    Matches contract formulas.bus_demand_kw.
    """
    consumers = clinic + homes + school + pump + ev_hub + cold
    return consumers + (0.0 if gen_active else hospital)


def feeder_flow_kw(bus: float, solar: float, bess: float) -> float:
    """Net feeder flow (kW) = |bus_demand - solar - bess|.

    Solar and BESS connect on the town bus downstream of feeder breakers,
    so feeders carry only net flow. Matches contract formulas.

    In all operating states including outage (where import is 0 and
    solar + bess carry the bus).
    """
    return abs(bus - solar - bess)


def feeders_pu(p_kw: float, reroute: bool = False, line_b_fault: bool = False, line_c_fault: bool = False) -> tuple[float, float]:
    """Per-unit loading on Line B and Line C.

    Normal:  line_b_pu = 0.68 * S / 700, line_c_pu = (0.32 * S + 81) / 450
    Fault + reroute: line_b_pu = 0.0, line_c_pu = (S + 81) / 450
    Line C fault: line_c_pu = 0.0, line_b_pu carries full load

    Where S = P / PF.

    Matches contract formulas.feeder_loading.
    """
    s = p_kw / PF
    if line_c_fault:
        # Line C faulted, all load on Line B
        return s / S_B, 0.0
    if reroute or line_b_fault:
        return 0.0, (s + C_BASE) / S_C
    return 0.68 * s / S_B, (0.32 * s + C_BASE) / S_C


def import_kw(p_kw: float, outage: bool, utility_available: bool = True) -> float:
    """Grid import (kW). 0 while islanded (outage_active == true) or utility unavailable.

    Matches contract formulas.import_kw.
    """
    if outage or not utility_available:
        return 0.0
    return p_kw


def load_pu_from_import(import_kw_value: float) -> float:
    """Per-unit load = import_kw / 950.0.

    Matches contract formulas.load_pu.
    """
    return import_kw_value / TRANSFORMER_KW_BASIS
