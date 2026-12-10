"""Clock and solar model for the microgrid engine.

Pure functions — no globals, no state. All formulas match
`contract/api_contract.json` section "formulas".
"""
import math


def smoothstep(a: float, b: float, x: float) -> float:
    """Smooth Hermite interpolation between 0 and 1 over [a, b]."""
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3.0 - 2.0 * t)


def daylight(h: float) -> float:
    """Daylight factor in [0, 1]. 1 = full day, 0 = full night.

    Blend around sunrise (5.5–6.5) and sunset (17.5–18.5).
    Matches contract formulas.daylight_factor.
    """
    return smoothstep(5.5, 6.5, h) * (1.0 - smoothstep(17.5, 18.5, h))


def solar_clear_kw(h: float) -> float:
    """Clear-sky solar power (kW). Zero before 06:00 and after 18:00.

    Matches contract formulas.solar_clear_kw:
    300 * max(0, sin(pi * (sim_hour - 6) / 12))
    """
    return 300.0 * max(0.0, math.sin(math.pi * (h - 6.0) / 12.0))


def solar_kw(h: float, storm: float) -> float:
    """Solar power (kW) derated by storm intensity.

    Matches contract formulas.solar_kw:
    solar_clear_kw(sim_hour) * (1 - 0.9 * storm_intensity)
    """
    return solar_clear_kw(h) * (1.0 - 0.9 * storm)


def sim_hour(start_hour: float, t_min: int) -> float:
    """Sim clock hour-of-day = (start_hour + t_min / 60) mod 24.

    Matches contract formulas.sim_hour.
    """
    return (start_hour + t_min / 60.0) % 24.0
