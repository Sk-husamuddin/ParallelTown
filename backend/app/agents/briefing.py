"""Manager briefing: what the problem is, which options the agent weighed, why it chose one, and the steps it will run."""
import html
LIMIT_C, TANK_MIN_M, ENS_KW_TO_KWH = 105.0, 2.4, 0.25

def requires_approval(p: dict, outage_active: bool) -> bool:
    """Tier 2 curtailment (homes/school) or any action during an outage needs the manager."""
    return bool(outage_active or p["homes_curtail_pct"] > 0 or p["school_curtail_pct"] > 0)

def is_do_nothing(p: dict) -> bool:
    return (p["bess_kw"] == 0 and p["ev_throttle_pct"] == 0 and not p["cold_storage_curtailed"]
            and p["homes_curtail_pct"] == 0 and p["school_curtail_pct"] == 0 and not p["reroute_to_line_c"])

def _key(t: dict) -> tuple:
    w = t["worst_case_result"]
    return (round(w["energy_not_served_kwh"], 3), round(ENS_KW_TO_KWH * abs(t["parameters"]["bess_kw"]), 3), round(w["peak_hotspot_c"], 2))

def candidates(tiles: list[dict]) -> list[dict]:
    return [t for t in tiles if t["action_id"] != "LIVE"]

def pick_fallback(
    tiles: list[dict],
    outage_active: bool,
    minutes_to_breach: float | None,
    exclude_action_id: str | None = None,
):
    """Plan to run if the manager rejects or does not answer. Returns (tile | None, emergency_override).

    Never returns a vetoed plan, and prefers an approved alternative other than
    the rejected `exclude_action_id` when available.
    """
    ok = [t for t in candidates(tiles) if t["verdict"] == "approved"]
    free = [t for t in ok if not requires_approval(t["parameters"], outage_active)]
    alt_free = [t for t in free if t["action_id"] != exclude_action_id]
    if alt_free:
        return min(alt_free, key=_key), False                   # Different Tier 3 only: no approval needed
    if free:
        return min(free, key=_key), False                       # Tier 3 only: no approval needed
    alt_ok = [t for t in ok if t["action_id"] != exclude_action_id]
    if alt_ok and (outage_active or (minutes_to_breach is not None and minutes_to_breach <= 15)):
        return min(alt_ok, key=_key), True                      # Different emergency backup (Tier 2/islanded)
    if ok and (outage_active or (minutes_to_breach is not None and minutes_to_breach <= 15)):
        return min(ok, key=_key), True                          # Last-resort emergency: Tier 2 allowed, Tier 1 never
    return None, False

def steps_from_params(p: dict) -> list[str]:
    s = []
    if p["bess_kw"] > 0: s.append(f"Discharge the battery at {p['bess_kw']:.0f} kW to cover the peak")
    elif p["bess_kw"] < 0: s.append(f"Charge the battery at {-p['bess_kw']:.0f} kW")
    if p["ev_throttle_pct"] > 0: s.append(f"Throttle the EV hub by {p['ev_throttle_pct'] * 100:.0f}% (Tier 3)")
    if p["cold_storage_curtailed"]: s.append("Curtail cold storage to half load (Tier 3)")
    if p["pump_pct"] == 0: s.append("Pause the water pump (tank stays above its 2.4 m minimum)")
    elif p["pump_pct"] < 1: s.append(f"Run the water pump at {p['pump_pct'] * 100:.0f}%")
    if p["homes_curtail_pct"] > 0: s.append(f"Curtail homes by {p['homes_curtail_pct'] * 100:.0f}% (Tier 2, needs manager approval)")
    if p["school_curtail_pct"] > 0: s.append(f"Curtail the school by {p['school_curtail_pct'] * 100:.0f}% (Tier 2, needs manager approval)")
    if p["reroute_to_line_c"]: s.append("Reroute Line B load onto Line C")
    s.append("Keep the hospital on its protected supply (Tier 1 is never curtailed)")
    s.append("Re-run the guardrail on the live state, apply, then monitor the 15-minute forecast")
    return s

def _breaches(w: dict) -> list[str]:
    b = []
    if w["peak_hotspot_c"] > LIMIT_C: b.append(f"transformer hot-spot would reach {w['peak_hotspot_c']:.1f} C (limit {LIMIT_C:.0f} C)")
    if w["max_line_b_pu"] > 1: b.append(f"Line B would load to {w['max_line_b_pu']:.2f} pu")
    if w["max_line_c_pu"] > 1: b.append(f"Line C would load to {w['max_line_c_pu']:.2f} pu")
    if w["min_tank_m"] < TANK_MIN_M: b.append(f"water tank would fall to {w['min_tank_m']:.2f} m (minimum {TANK_MIN_M} m)")
    if w["energy_not_served_kwh"] > 0 and not b: b.append(f"{w['energy_not_served_kwh']:.0f} kWh of demand could not be served")
    return b

def _why(sel: dict, tiles: list[dict]) -> list[str]:
    w, p = sel["worst_case_result"], sel["parameters"]
    why = [f"Worst-case hot-spot {w['peak_hotspot_c']:.1f} C stays within the {LIMIT_C:.0f} C limit",
           f"Feeders stay at or below 1.00 pu (Line B {w['max_line_b_pu']:.2f}, Line C {w['max_line_c_pu']:.2f}) and the tank stays at or above {w['min_tank_m']:.2f} m"]
    why.append("It sheds no load" if w["energy_not_served_kwh"] == 0 else
               f"It sheds {w['energy_not_served_kwh']:.1f} kWh, the least of any approved plan")
    others = [t for t in candidates(tiles) if t["verdict"] == "approved" and t is not sel]
    why.append(f"It uses {ENS_KW_TO_KWH * abs(p['bess_kw']):.0f} kWh of battery" + (" (lowest among plans that shed the same energy)" if others else ""))
    return why

def build_briefing(plan: dict, *, trigger: dict, minutes_to_breach: float | None, outage_active: bool,
                   deadline_real_s: float, channels: list[str], briefing_id: str) -> dict:
    tiles = plan["tiles"]; cand = candidates(tiles)
    sel = next((t for t in cand if t["action_id"] == plan["selected_action_id"]), None)
    nothing = next((t for t in cand if is_do_nothing(t["parameters"])), None)
    breaches = _breaches(nothing["worst_case_result"]) if nothing else []
    problem = {"summary": ("If nothing is done: " + "; ".join(breaches)) if breaches else "No limit breach predicted; routine optimisation",
               "worst_case_peak_hotspot_c": nothing["worst_case_result"]["peak_hotspot_c"] if nothing else 0.0,
               "limit_c": LIMIT_C, "minutes_to_breach": minutes_to_breach,
               "at_risk": [x for x in ("transformer", "feeders", "water tank", "supply") if breaches]}
    options = [{"action_id": t["action_id"], "label": t["label"], "verdict": t["verdict"],
                "veto_code": (t["veto_reason"] or "").split(":")[0] or None,
                "energy_not_served_kwh": t["worst_case_result"]["energy_not_served_kwh"],
                "battery_kwh": round(ENS_KW_TO_KWH * abs(t["parameters"]["bess_kw"]), 3),
                "worst_case_peak_hotspot_c": t["worst_case_result"]["peak_hotspot_c"],
                "summary": t["veto_reason"] or "Approved by the guardrail"} for t in cand]
    rejected = []
    for t in cand:
        if t is sel: continue
        if t["verdict"] == "vetoed": rejected.append({"action_id": t["action_id"], "reason": t["veto_reason"] or "Vetoed by the guardrail"})
        elif sel: rejected.append({"action_id": t["action_id"], "reason": f"Approved but ranked lower: sheds {t['worst_case_result']['energy_not_served_kwh']:.1f} kWh and uses "
                                   f"{ENS_KW_TO_KWH * abs(t['parameters']['bess_kw']):.0f} kWh of battery vs {sel['worst_case_result']['energy_not_served_kwh']:.1f} kWh and "
                                   f"{ENS_KW_TO_KWH * abs(sel['parameters']['bess_kw']):.0f} kWh for the chosen plan"})
    need = bool(sel) and requires_approval(sel["parameters"], outage_active)
    fb, emergency = pick_fallback(
        tiles,
        outage_active,
        minutes_to_breach,
        exclude_action_id=sel["action_id"] if sel else None,
    )
    return {"briefing_id": briefing_id, "replay_id": plan["replay_id"], "created_sim_min": trigger.get("t_sim_min", 0),
            "trigger": {"kind": trigger["kind"], "event_id": trigger.get("event_id"), "text": trigger["text"]},
            "problem": problem, "options": options,
            "decision": {"selected_action_id": sel["action_id"] if sel else None,
                         "why": _why(sel, tiles) if sel else ["No plan passed the guardrail; holding the current state and escalating"],
                         "rejected": rejected},
            "steps": [{"n": i + 1, "text": t} for i, t in enumerate(steps_from_params(sel["parameters"]) if sel else ["Hold the current state", "Escalate to the manager"])],
            "approval": {"required": need, "status": "pending" if need else "not_required", "channels": channels if need else ["dashboard"],
                         "deadline_real_s": deadline_real_s if need else None, "responded_by": None,
                         "fallback": {"action_id": fb["action_id"] if fb else None, "emergency_override": emergency,
                                      "policy": "On rejection or no reply, run the best approved plan that needs no approval; if none exists and a breach is imminent or the grid is islanded, run the best approved plan as an emergency override. Tier 1 is never curtailed."}}}

def render_telegram(b: dict, max_chars: int = 3500) -> str:
    e = html.escape
    sel_id = b["decision"]["selected_action_id"]
    plan_id = b.get("replay_id", "")
    approved = [o for o in b["options"] if o["verdict"] == "approved"]
    sel_opt = next((o for o in approved if o["action_id"] == sel_id), None)

    lines = [
        f"<b>ParallelTown Briefing #{e(b['briefing_id'])}</b>",
        f"Plan ID: <code>{e(str(plan_id))}</code>",
        "",
        f"<b>Problem</b>\n{e(b['problem']['summary'])}",
        "",
        f"<b>Decision: {e(str(sel_id or 'No safe automated plan passed'))}</b>",
    ]
    if sel_opt:
        lines.append(
            f"Recommended: {e(sel_opt['label'])} — ENS {sel_opt['energy_not_served_kwh']:.1f} kWh, "
            f"peak {sel_opt['worst_case_peak_hotspot_c']:.1f} C"
        )
    # Show approved options (primary + alternatives)
    if approved:
        lines.append("")
        lines.append("<b>Options weighed</b>")
        for o in approved[:4]:
            lines.append(
                f"  {e(o['action_id'])}: {e(o['label'])} — ENS {o['energy_not_served_kwh']:.1f} kWh, "
                f"peak {o['worst_case_peak_hotspot_c']:.1f} C"
            )
    lines.append("")
    lines.append("<b>Steps</b>")
    for s in b["steps"][:4]:
        lines.append(f"{s['n']}. {e(s['text'])}")
    a = b["approval"]
    if a["required"]:
        fb = a["fallback"]["action_id"]
        lines.append("")
        lines.append(
            f"<b>Your approval is needed</b>. Reply within {int(a['deadline_real_s'] or 90)} s, or the agent runs backup "
            f"{e(str(fb or 'HOLD'))}{' as emergency override' if a['fallback']['emergency_override'] else ''}."
        )
    text = "\n".join(lines)
    return text if len(text) <= max_chars else text[: max_chars - 20] + "\n... (see dashboard)"
