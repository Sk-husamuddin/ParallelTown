"""Load tier classification and curtailment rules.

Defines which loads are protected (Tier 1), curtailable with approval
(Tier 2), or curtailable without approval (Tier 3). Used by the guardrail
and planner to enforce policy boundaries.

The manager-approval rule lives in app.guardrail.rules and is imported here
so the rule exists in exactly one place (matching constants.approval).
"""
from app.guardrail.rules import requires_manager_approval as _rule

# Tier 1 — protected / immutable (never AI-curtailed)
TIER_1_LOADS = {"hospital_tier1"}

# Tier 2 — curtailable, requires manager approval when > 0
TIER_2_LOADS = {"homes_curtail_pct", "school_curtail_pct"}

# Tier 3 — curtailable, no manager approval required
TIER_3_LOADS = {"ev_throttle_pct", "cold_storage_curtailed"}

# Curtailment caps (from contract constants.caps)
CAPS = {
    "ev_throttle_pct": 0.60,
    "homes_curtail_pct": 0.50,
    "school_curtail_pct": 0.50,
}


def is_tier1(target: str) -> bool:
    """True if the target is a Tier 1 (protected) load."""
    return target in TIER_1_LOADS


def is_tier2(param: str) -> bool:
    """True if the parameter is a Tier 2 (approval-required) curtailment."""
    return param in TIER_2_LOADS


def is_tier3(param: str) -> bool:
    """True if the parameter is a Tier 3 (no-approval) curtailment."""
    return param in TIER_3_LOADS


def tier_for_param(param: str) -> str | None:
    """Return the tier name ('1', '2', '3') for a parameter, or None."""
    if param in TIER_1_LOADS:
        return "1"
    if param in TIER_2_LOADS:
        return "2"
    if param in TIER_3_LOADS:
        return "3"
    return None


def cap_for_param(param: str) -> float | None:
    """Return the maximum allowed value for a curtailable parameter."""
    return CAPS.get(param)


def requires_manager_approval(action: dict, outage_active: bool = False) -> bool:
    """Whether manager approval is required for this action.

    Delegates to the single rule in app.guardrail.rules.
    """
    return _rule(action, outage_active)
