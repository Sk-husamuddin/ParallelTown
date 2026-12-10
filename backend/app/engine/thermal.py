"""Transformer thermal model — simplified IEC 60076-7 exponential form.

Pure functions for steady-state and per-step thermal math.
Thermal state (d_theta_o, d_theta_h) is kept in the Engine, not
recomputed from scratch each step (per BACKEND_GUIDE.md §2.5).

Constants are the suggested ONAN distribution-transformer values from
BACKEND_GUIDE.md §2.5. They should be confirmed and moved into
`contract/constants.thermal` (open decision #2).
"""

import math

# IEC 60076-7 thermal constants (suggested, to be confirmed + added to contract)
X = 0.8          # top-oil rise exponent
Y = 1.6          # hot-spot gradient exponent
K11 = 1.0        # top-oil time constant factor
K22 = 2.0        # hot-spot time constant factor
TAU_O_MIN = 180.0    # top-oil time constant (minutes)
TAU_W_MIN = 4.0      # winding/hot-spot time constant (minutes)
D_THETA_OR_K = 55.0  # steady top-oil rise at rated load (K)
H_GR_K = 23.0        # steady hot-spot gradient at rated load (K)
R = 5.0              # ratio of load-loss to no-load loss


def steady_top_oil_rise(k: float) -> float:
    """Steady-state top-oil rise above ambient (K).

    d_theta_o_ss = d_theta_or * ((1 + R * K^2) / (1 + R)) ** x
    """
    return D_THETA_OR_K * ((1.0 + R * k * k) / (1.0 + R)) ** X


def steady_hotspot_gradient(k: float) -> float:
    """Steady-state hot-spot gradient above top oil (K).

    d_theta_h_ss = H * gr * K ** y
    """
    return H_GR_K * k ** Y


def step_thermal(
    d_theta_o: float,
    d_theta_h: float,
    k: float,
    dt_min: float,
) -> tuple[float, float]:
    """Advance thermal state by dt_min minutes.

    d_theta_o += (d_theta_o_ss - d_theta_o) * (1 - exp(-dt / (k11 * tau_o)))
    d_theta_h += (d_theta_h_ss - d_theta_h) * (1 - exp(-dt / (k22 * tau_w)))

    Returns (new_d_theta_o, new_d_theta_h).
    """
    d_theta_o_ss = steady_top_oil_rise(k)
    d_theta_h_ss = steady_hotspot_gradient(k)

    new_d_theta_o = d_theta_o + (d_theta_o_ss - d_theta_o) * (
        1.0 - math.exp(-dt_min / (K11 * TAU_O_MIN))
    )
    new_d_theta_h = d_theta_h + (d_theta_h_ss - d_theta_h) * (
        1.0 - math.exp(-dt_min / (K22 * TAU_W_MIN))
    )
    return new_d_theta_o, new_d_theta_h
