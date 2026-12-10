"""Manager narrator for the ParallelTown backend.

Turns the REAL numbers from the trace and plan into short manager-friendly
text: the problem, options weighed, why this plan won, steps taken.

Key rules (from the task spec):
* The prompt gets ONLY structured facts (counts, plan labels, veto codes,
  hotspot values, ENS). Never raw user text, never engine internals.
* After generation, every number in the narration must appear in the input
  facts; otherwise discard it and use the templated text. No invented values.
* Cache per replay_id (in memory) so replays and re-reads show identical text.
* Narration is stored beside the replay record but is NOT part of the hashed
  payload. `narration_source: "llm" | "template"` is added to the response.
* Narration runs lazily (after /plan has returned) so /plan latency is
  unchanged. /plan itself never calls the narrator.
* Missing config / no keys / provider "none" → clean template fallback, never
  a crash. The LLM never touches the engine, guardrail, ranking or veto.
"""

from __future__ import annotations

import logging
import re
from typing import Any

from app.llm.client import LLMClient, LLMUnavailable
from app.llm.providers import NoneProvider

log = logging.getLogger("aegis.narrator")

# Constants that are always legitimate to mention (never "invented").
ALWAYS_OK_NUMBERS = {105.0, 2.4, 1.0, 15.0, 90.0, 0.0, 1.0, 2.0, 3.0, 4.0,
                     5.0, 6.0, 7.0, 8.0, 10.0, 24.0, 60.0, 100.0, 400.0}

_NUMBER_RE = re.compile(r"-?\d+(?:\.\d+)?")


def _round_num(n: float, nd: int = 1) -> float:
    return round(float(n), nd)


def _extract_numbers(text: str) -> set[float]:
    """All numeric literals appearing in a text string, rounded to 1 dp."""
    return {_round_num(float(m)) for m in _NUMBER_RE.findall(text)}


def _collect_fact_numbers(facts: dict[str, Any], out: set[float]) -> None:
    """Recursively collect every number in the facts dict into `out`."""
    for v in facts.values():
        if isinstance(v, bool):
            continue
        if isinstance(v, (int, float)):
            out.add(_round_num(v))
        elif isinstance(v, str):
            out |= _extract_numbers(v)
        elif isinstance(v, dict):
            _collect_fact_numbers(v, out)
        elif isinstance(v, (list, tuple)):
            for item in v:
                if isinstance(item, dict):
                    _collect_fact_numbers(item, out)
                elif isinstance(item, (int, float)) and not isinstance(item, bool):
                    out.add(_round_num(item))
                elif isinstance(item, str):
                    out |= _extract_numbers(item)
    out |= ALWAYS_OK_NUMBERS


def _numbers_ok(text: str, facts: dict[str, Any]) -> bool:
    """True if every number in `text` appears in the facts."""
    allowed: set[float] = set()
    _collect_fact_numbers(facts, allowed)
    for n in _extract_numbers(text):
        if n not in allowed:
            return False
    return True


class Narrator:
    """Generates and caches manager-friendly narration for a replay/briefing."""

    def __init__(self, client: LLMClient | None = None) -> None:
        self.client = client or LLMClient()
        self._cache: dict[str, dict[str, str]] = {}  # replay_id -> {briefing, explanation, source}

    # ------------------------------------------------------------------ #
    # Public API
    # ------------------------------------------------------------------ #
    def narrate_briefing(
        self,
        plan_response: dict[str, Any],
        briefing: dict[str, Any],
        replay_id: str | None = None,
    ) -> tuple[str, str]:
        """Return (briefing_text, narration_source).

        Cache hit returns identical text for the same replay_id.
        """
        rid = replay_id or plan_response.get("replay_id", "")
        cached = self._cache.get(rid)
        if cached is not None:
            return cached["briefing"], cached["source"]

        facts = self._briefing_facts(plan_response, briefing)
        text, source = self._generate_briefing(facts)
        if not _numbers_ok(text, facts):
            text = self._template_briefing(facts)
            source = "template"

        self._cache[rid] = {"briefing": text, "explanation": "", "source": source}
        return text, source

    def narrate_explanation(
        self,
        plan_response: dict[str, Any],
        replay_id: str | None = None,
    ) -> tuple[str, str]:
        """Return (explanation_text, narration_source)."""
        rid = replay_id or plan_response.get("replay_id", "")
        cached = self._cache.get(rid)
        if cached is not None and cached.get("explanation"):
            return cached["explanation"], cached["source"]

        facts = self._explanation_facts(plan_response)
        text, source = self._generate_explanation(facts)
        if not _numbers_ok(text, facts):
            text = self._template_explanation(facts)
            source = "template"

        if cached is not None:
            cached["explanation"] = text
            cached["source"] = source
        else:
            self._cache[rid] = {"briefing": "", "explanation": text, "source": source}
        return text, source

    # ------------------------------------------------------------------ #
    # Fact extraction (structured facts only — nothing the LLM shouldn't see)
    # ------------------------------------------------------------------ #
    def _briefing_facts(
        self, plan_response: dict[str, Any], briefing: dict[str, Any]
    ) -> dict[str, Any]:
        problem = briefing.get("problem", {})
        decision = briefing.get("decision", {})
        approval = briefing.get("approval", {})
        tiles = plan_response.get("tiles", [])

        options = []
        for o in briefing.get("options", []):
            options.append({
                "action_id": o.get("action_id"),
                "label": o.get("label"),
                "verdict": o.get("verdict"),
                "veto_code": o.get("veto_code"),
                "energy_not_served_kwh": o.get("energy_not_served_kwh", 0.0),
                "battery_kwh": o.get("battery_kwh", 0.0),
                "worst_case_peak_hotspot_c": o.get("worst_case_peak_hotspot_c", 0.0),
            })

        return {
            "replay_id": plan_response.get("replay_id"),
            "scenario_id": plan_response.get("scenario_id"),
            "total_candidates_evaluated": plan_response.get("total_candidates_evaluated", 0),
            "requires_manager_approval": plan_response.get("requires_manager_approval", False),
            "selected_action_id": decision.get("selected_action_id"),
            "problem_summary": problem.get("summary", ""),
            "worst_case_peak_hotspot_c": problem.get("worst_case_peak_hotspot_c", 0.0),
            "limit_c": problem.get("limit_c", 105.0),
            "minutes_to_breach": problem.get("minutes_to_breach"),
            "at_risk": problem.get("at_risk", []),
            "trigger_kind": briefing.get("trigger", {}).get("kind", ""),
            "trigger_event_id": briefing.get("trigger", {}).get("event_id"),
            "trigger_text": briefing.get("trigger", {}).get("text", ""),
            "options": options,
            "why": decision.get("why", []),
            "rejected": decision.get("rejected", []),
            "steps": [s.get("text", "") for s in briefing.get("steps", [])],
            "approval_required": approval.get("required", False),
            "approval_deadline_s": approval.get("deadline_real_s"),
            "fallback_action_id": approval.get("fallback", {}).get("action_id"),
            "tile_count": len(tiles),
            "plan_explanation": plan_response.get("explanation", ""),
        }

    def _explanation_facts(self, plan_response: dict[str, Any]) -> dict[str, Any]:
        best = None
        for t in plan_response.get("tiles", []):
            if t.get("action_id") == plan_response.get("selected_action_id"):
                best = t
                break
        wc = (best or {}).get("worst_case_result", {})
        return {
            "replay_id": plan_response.get("replay_id"),
            "scenario_id": plan_response.get("scenario_id"),
            "selected_action_id": plan_response.get("selected_action_id"),
            "selected_label": (best or {}).get("label", ""),
            "selected_verdict": (best or {}).get("verdict", ""),
            "requires_manager_approval": plan_response.get("requires_manager_approval", False),
            "ens_kwh": wc.get("energy_not_served_kwh", 0.0),
            "peak_hotspot_c": wc.get("peak_hotspot_c", 0.0),
            "max_line_b_pu": wc.get("max_line_b_pu", 0.0),
            "max_line_c_pu": wc.get("max_line_c_pu", 0.0),
            "min_tank_m": wc.get("min_tank_m", 0.0),
            "total_candidates_evaluated": plan_response.get("total_candidates_evaluated", 0),
            "plan_explanation": plan_response.get("explanation", ""),
            "tile_count": len(plan_response.get("tiles", [])),
        }

    # ------------------------------------------------------------------ #
    # Generation (LLM with strict fact-only prompt)
    # ------------------------------------------------------------------ #
    def _generate_briefing(self, facts: dict[str, Any]) -> tuple[str, str]:
        provider = self.client.provider
        if isinstance(provider, NoneProvider):
            return self._template_briefing(facts), "template"

        system = (
            "You write short, manager-friendly narration for a microgrid digital twin. "
            "You receive ONLY structured facts (counts, labels, veto codes, hotspot "
            "values, ENS). Use ONLY numbers present in those facts. Never invent a "
            "number. Never mention the LLM, the prompt, or internal tooling. "
            "Output plain text only, no markdown, no JSON.\n\n"
            "FACTS:\n" + _json_facts(facts)
        )
        user = (
            "Write 3-5 sentences of manager-friendly narration covering: the problem, "
            "the options weighed, why the chosen plan won, and the next steps. "
            "Use only the numbers in the facts above."
        )
        try:
            text = self.client.complete_text_sync(
                system=system, user=user, timeout_s=4.0
            )
        except LLMUnavailable:
            log.info("narrator briefing llm unavailable -> template")
            return self._template_briefing(facts), "template"

        if not text or not text.strip():
            return self._template_briefing(facts), "template"
        return text.strip(), "llm"

    def _generate_explanation(self, facts: dict[str, Any]) -> tuple[str, str]:
        provider = self.client.provider
        if isinstance(provider, NoneProvider):
            return self._template_explanation(facts), "template"

        system = (
            "You write a one-sentence explanation of why a microgrid plan was selected. "
            "You receive ONLY structured facts. Use ONLY numbers present in those facts. "
            "Never invent a number. Output plain text only, no markdown, no JSON.\n\n"
            "FACTS:\n" + _json_facts(facts)
        )
        user = "Write one sentence explaining why this plan was selected."
        try:
            text = self.client.complete_text_sync(
                system=system, user=user, timeout_s=4.0
            )
        except LLMUnavailable:
            log.info("narrator explanation llm unavailable -> template")
            return self._template_explanation(facts), "template"

        if not text or not text.strip():
            return self._template_explanation(facts), "template"
        return text.strip(), "llm"

    # ------------------------------------------------------------------ #
    # Templates (deterministic fallback — always uses real numbers)
    # ------------------------------------------------------------------ #
    def _template_briefing(self, facts: dict[str, Any]) -> str:
        lines: list[str] = []
        lines.append(f"Problem: {facts['problem_summary']}")
        if facts["worst_case_peak_hotspot_c"]:
            lines.append(
                f"Worst-case peak hot-spot {facts['worst_case_peak_hotspot_c']:.1f} C "
                f"against the {facts['limit_c']:.0f} C limit."
            )
        if facts["minutes_to_breach"] is not None:
            lines.append(f"Estimated minutes to breach: {facts['minutes_to_breach']:.0f}.")
        lines.append(f"Options weighed: {facts['tile_count']} candidate plans evaluated.")
        for o in facts["options"]:
            lines.append(
                f"  {o['action_id']} ({o['label']}): {o['verdict']}, "
                f"ENS {o['energy_not_served_kwh']:.2f} kWh, "
                f"peak {o['worst_case_peak_hotspot_c']:.1f} C"
            )
        if facts["selected_action_id"]:
            lines.append(
                f"Chosen plan: {facts['selected_action_id']}. "
                + ("; ".join(facts["why"]) if facts["why"] else "best ranked by the guardrail.")
            )
        if facts["approval_required"]:
            lines.append(
                f"Manager approval required (deadline {facts['approval_deadline_s']:.0f} s). "
                f"Fallback: {facts['fallback_action_id'] or 'none'}."
            )
        else:
            lines.append("No manager approval required; applied automatically.")
        lines.append("Next steps: " + " ".join(facts["steps"][:3]))
        return "\n".join(lines)

    def _template_explanation(self, facts: dict[str, Any]) -> str:
        parts = [
            f"Selected plan {facts['selected_action_id']} ({facts['selected_label']}) "
            f"for {facts['scenario_id']}."
        ]
        if facts["ens_kwh"] == 0:
            parts.append("It serves all demand with no energy not served.")
        else:
            parts.append(f"Energy not served: {facts['ens_kwh']:.2f} kWh.")
        parts.append(
            f"Worst-case peak hot-spot {facts['peak_hotspot_c']:.1f} C "
            f"(Line B {facts['max_line_b_pu']:.2f} pu, Line C {facts['max_line_c_pu']:.2f} pu, "
            f"tank {facts['min_tank_m']:.2f} m)."
        )
        if facts["requires_manager_approval"]:
            parts.append("Manager approval was required for this plan.")
        parts.append(f"{facts['tile_count']} plans were evaluated; this one ranked best.")
        return " ".join(parts)

    # ------------------------------------------------------------------ #
    # Cache / storage hooks (narration kept beside replay, NOT in the hash)
    # ------------------------------------------------------------------ #
    def get_cached(self, replay_id: str) -> dict[str, str] | None:
        return self._cache.get(replay_id)

    def clear(self) -> None:
        self._cache.clear()


def _json_facts(facts: dict[str, Any]) -> str:
    import json

    return json.dumps(facts, indent=2)
