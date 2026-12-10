"""Plan ranking for the grid-search planner.

Rank key (lower is better — sort by tuple, never by `score`):
    rank_key = (round(ENS_kwh, 3), round(0.25 * abs(bess_kw), 3),
                round(worst_peak_hotspot_c, 2))

`score = 1e12 * O1 + 1e6 * O2 + O3` is DISPLAY ONLY — float precision
degrades at large ENS, so never sort or compare on it.
"""


def rank_key(ens_kwh: float, bess_kw: float, worst_peak_c: float) -> tuple:
    """Return the lexicographic rank key for a plan.

    O1 = ENS (kWh) — lower is better
    O2 = 0.25 * abs(bess_kw) (kWh) — lower is better (less battery wear)
    O3 = worst-case peak hotspot (C) — lower is better
    """
    return (
        round(ens_kwh, 3),
        round(0.25 * abs(bess_kw), 3),
        round(worst_peak_c, 2),
    )


def pick_best(plans: list[dict]) -> dict | None:
    """Select the best approved plan by rank_key.

    Returns None if no plan is approved — never a "least bad" plan.
    """
    ok = [p for p in plans if p.get("verdict") == "approved"]
    if not ok:
        return None
    return min(ok, key=lambda p: p["rank_key"])
