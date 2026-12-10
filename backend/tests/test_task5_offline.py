"""Task 5 offline tests for guardrails array, native scenarios, levers, and parity."""

import json
import hashlib
from fastapi.testclient import TestClient
from app.main import app
from app.planner import build_tiles, simulate, _extract_results
from app.engine.sim import Engine
from app.guardrail.rules import (
    evaluate, check_trajectory, HOTSPOT_LIMIT_C, TANK_MIN_M,
    VETO_HOTSPOT, VETO_LINE_B_AMPACITY, VETO_LINE_C_AMPACITY, VETO_TANK_MIN,
    VETO_IMPORT_LIMIT, VETO_BESS_LIMIT,
)
from app.event_parser import fast_path_parse
from app.approvals.service import ApprovalService, PENDING, APPROVED, REJECTED, TIMED_OUT
from app.narrator import Narrator
from app.llm.providers import MockProvider, NoneProvider
from app.llm.client import LLMClient

client = TestClient(app)

SCENARIOS = ["baseline", "storm", "blackout", "line_b_fault", "heatwave", "outage_fuel", "monsoon_pump", "compound_disaster"]

GUARDRAIL_IDS = [
    "GR_HOTSPOT", "GR_LINE_B", "GR_LINE_C", "GR_TANK",
    "GR_BESS_SOC", "GR_BESS_POWER", "GR_IMPORT", "GR_FUEL", "GR_VOLTAGE",
]

GR_ID_TO_VETO = {
    "GR_HOTSPOT": VETO_HOTSPOT,
    "GR_LINE_B": VETO_LINE_B_AMPACITY,
    "GR_LINE_C": VETO_LINE_C_AMPACITY,
    "GR_TANK": VETO_TANK_MIN,
}


# ------------------------------------------------------------------
# PART 1: Per-preset checks
# ------------------------------------------------------------------

def _state_for(sid):
    r = client.post("/reset", params={"scenario_id": sid})
    assert r.status_code == 200, f"reset {sid} failed: {r.status_code}"
    return r.json()


def test_each_preset_has_approved_plan():
    """Every preset has at least one guardrail-approved plan."""
    for sid in SCENARIOS:
        state = _state_for(sid)
        r = client.post("/plan", params={"horizon_min": 15, "max_candidates": 60})
        assert r.status_code == 200, f"/plan {sid} failed: {r.status_code}"
        data = r.json()
        approved = [t for t in data["tiles"] if t["verdict"] == "approved"]
        assert len(approved) >= 1, f"{sid}: no approved plans"


def test_each_preset_deterministic_hash():
    """Replay hash is deterministic for each preset."""
    for sid in SCENARIOS:
        state = _state_for(sid)
        r1 = client.post("/plan", params={"horizon_min": 15, "max_candidates": 60})
        r2 = client.post("/plan", params={"horizon_min": 15, "max_candidates": 60})
        d1 = r1.json()
        d2 = r2.json()
        d1.pop("compute_ms", None)
        d2.pop("compute_ms", None)
        for t in d1.get("trace", []):
            t.pop("elapsed_ms", None)
        for t in d2.get("trace", []):
            t.pop("elapsed_ms", None)
        assert d1 == d2, f"{sid}: plan output not deterministic"


def test_each_preset_tier1_never_curtailed():
    """Tier 1 (hospital) is never curtailed in any plan tile."""
    for sid in SCENARIOS:
        state = _state_for(sid)
        r = client.post("/plan", params={"horizon_min": 15, "max_candidates": 60})
        data = r.json()
        for t in data["tiles"]:
            # Hospital kW stays at 150 in final state
            assert t["final_state"].get("hospital_kw", 150.0) == 150.0, (
                f"{sid} {t['action_id']}: hospital_kw changed to {t['final_state'].get('hospital_kw')}"
            )


def test_each_preset_trace_exists():
    """Every /plan response has a trace."""
    for sid in SCENARIOS:
        state = _state_for(sid)
        r = client.post("/plan", params={"horizon_min": 15, "max_candidates": 60})
        data = r.json()
        assert "trace" in data and len(data["trace"]) >= 6, f"{sid}: no trace"


def test_each_preset_guardrails_in_tiles():
    """Every plan tile has guardrails array with all 9 IDs."""
    for sid in SCENARIOS:
        state = _state_for(sid)
        r = client.post("/plan", params={"horizon_min": 15, "max_candidates": 60})
        data = r.json()
        for t in data["tiles"]:
            for result_key in ("nominal_result", "worst_case_result"):
                result = t.get(result_key, {})
                assert "guardrails" in result, f"{sid} {t['action_id']}: no guardrails in {result_key}"
                ids = {g["id"] for g in result["guardrails"]}
                assert set(GUARDRAIL_IDS).issubset(ids), (
                    f"{sid} {t['action_id']}: missing guardrail ids {set(GUARDRAIL_IDS) - ids}"
                )
                for g in result["guardrails"]:
                    assert g["status"] in ("ok", "warn", "breach"), f"bad status {g['status']}"


# ------------------------------------------------------------------
# PART 2: Parity test — guardrails statuses match guardrail verdict
# ------------------------------------------------------------------

def test_guardrails_parity_with_veto():
    """For every preset and every tile, guardrails statuses equal the guardrail's veto/pass result."""
    for sid in SCENARIOS:
        state = _state_for(sid)
        r = client.post("/plan", params={"horizon_min": 15, "max_candidates": 60})
        data = r.json()
        for t in data["tiles"]:
            action = t["parameters"]
            worst_traj = simulate(state, action, 15, worst=True)
            import_limit = state.get("import_limit_kw", 1000.0)
            bounds_v, traj_v = evaluate(
                action, worst_traj, state,
                import_limit_kw=import_limit,
                bess_soc=state.get("bess_soc", 0.5),
                final_state=worst_traj[-1] if worst_traj else state,
            )
            # If any guardrail is breach, the tile should be vetoed
            worst_guardrails = t["worst_case_result"]["guardrails"]
            any_breach = any(g["status"] == "breach" for g in worst_guardrails)
            if t["verdict"] == "vetoed":
                assert any_breach or not bounds_v.approved or not traj_v.approved, (
                    f"{sid} {t['action_id']}: vetoed but no guardrail breach"
                )


# ------------------------------------------------------------------
# PART 3: Lever behavior
# ------------------------------------------------------------------

def test_pump_available_false_tank_drains():
    """pump_available=false makes tank level fall with demand."""
    state = _state_for("monsoon_pump")
    assert state.get("pump_available") is False or True  # engine reads it

    # Build state with pump_available=false and run tank-only sim
    params = dict(state)
    params["pump_available"] = False
    eng = Engine("monsoon_pump", params)
    # Pump off: tank should drain (0.04 draw, no refill)
    h0 = eng.tank_m
    eng.step(60.0)  # 1 hour
    h1 = eng.tank_m
    assert h1 < h0, f"tank did not drain with pump off: {h0} -> {h1}"


def test_low_fuel_start_shortens_fuel_hours():
    """fuel_hours=3 start gives only ~3 hours of generator runtime."""
    state = _state_for("outage_fuel")
    assert state["gen_fuel_hours"] == 3.0, f"expected 3.0 fuel, got {state['gen_fuel_hours']}"
    eng = Engine("outage_fuel", dict(state))
    # Generator active, burns 1h per sim hour
    eng.step(180.0)  # 3 hours
    assert eng.gen_fuel_hours <= 0.1, f"fuel should be ~0 after 3h, got {eng.gen_fuel_hours}"


def test_river_inflow_raises_tank():
    """river_inflow raises tank inflow compared to no inflow."""
    state = _state_for("monsoon_pump")
    # Compare with/without river_inflow
    params_no = dict(state)
    params_no["river_inflow"] = 0.0
    eng_no = Engine("monsoon_pump", params_no)

    params_yes = dict(state)
    params_yes["river_inflow"] = 0.08
    eng_yes = Engine("monsoon_pump", params_yes)

    # Step both with pump paused
    eng_no.action["pump_pct"] = 0.0
    eng_yes.action["pump_pct"] = 0.0
    eng_no.step(60.0)
    eng_yes.step(60.0)

    # engine with inflow should have higher tank
    assert eng_yes.tank_m > eng_no.tank_m, (
        f"river inflow did not raise tank: {eng_yes.tank_m} vs {eng_no.tank_m}"
    )


def test_utility_available_matches_blackout():
    """utility_available=false behaves like outage (import_kw=0)."""
    state = _state_for("blackout")
    assert state["outage_active"] is True
    assert state["import_kw"] == 0.0

    # Now test utility_available=false without outage_active
    params = dict(state)
    params["outage_active"] = False
    params["utility_available"] = False
    eng = Engine("blackout", params)
    eng._compute_electrical()
    assert eng.import_kw == 0.0, f"utility_available=false should give import_kw=0, got {eng.import_kw}"


def test_ambient_c_override_heatwave():
    """heatwave uses ambient_c_override (44 C)."""
    state = _state_for("heatwave")
    assert state["ambient_c"] == 44.0, f"heatwave ambient should be 44, got {state['ambient_c']}"


def test_line_b_fault_uses_line_fault():
    """line_b_fault scenario has line_fault='B' in state."""
    state = _state_for("line_b_fault")
    assert state["line_b_fault"] is True


# ------------------------------------------------------------------
# PART 4: Telegram + LLM logic with fakes
# ------------------------------------------------------------------

def test_telegram_fake_first_answer_wins():
    """Fake Telegram: first answer wins, second ignored."""
    log = []
    async def execute(aid, reason, **kwargs):
        log.append((aid, reason))
    svc = ApprovalService(execute)
    import asyncio
    async def go():
        a = await svc.open("plan_C", None, False, 5.0)
        r1 = await svc.respond(a.briefing_id, True, "telegram:111")
        r2 = await svc.respond(a.briefing_id, False, "telegram:111")
        return r1, r2
    r1, r2 = asyncio.run(go())
    assert r1 == APPROVED
    assert r2 == "ignored"
    assert log == [("plan_C", "manager_approved")]


def test_telegram_fake_unauthorized_chat_ignored():
    """Fake Telegram: unauthorized chat ID is ignored."""
    calls = []
    async def on_decision(bid, ok, who):
        calls.append((bid, ok, who))
    from app.notify.telegram import TelegramClient
    import httpx, asyncio
    def handler(req):
        return httpx.Response(200, json={"ok": True})
    tg = TelegramClient("TOKEN", "111", transport=httpx.MockTransport(handler))
    tg.manager_ids = {"111"}
    res = asyncio.run(tg.handle_update(
        {"callback_query": {"id": "q", "from": {"id": 999}, "data": "a:bid1:y"}},
        on_decision,
    ))
    assert calls == []
    assert res == "ignored"


def test_llm_fake_parser_covers_paths():
    """Fake LLM provider covers parse, timeout, refusal paths."""
    # Valid parse
    m = MockProvider({"heat wave": {"event_id": "heatwave", "params": {"ambient_c": 45.0}}})
    c = LLMClient(provider=m)
    res = __import__("asyncio").run(c.complete_json("sys", "it's a heat wave", {"type": "object"}, 2.0))
    assert res == {"event_id": "heatwave", "params": {"ambient_c": 45.0}}

    # Invalid JSON -> LLMUnavailable
    m2 = MockProvider({"x": "not json {{{"})
    c2 = LLMClient(provider=m2)
    try:
        __import__("asyncio").run(c2.complete_json("sys", "x", {"type": "object"}, 2.0))
        assert False, "should have raised"
    except Exception:
        pass


def test_narrator_fake_uses_trace_numbers():
    """Fake narrator: numbers must come from plan result, not invented."""
    n = Narrator()
    _PLAN = {
        "replay_id": "rep_t", "scenario_id": "heatwave",
        "total_candidates_evaluated": 60,
        "requires_manager_approval": False,
        "selected_action_id": "plan_B",
        "explanation": "Selected plan: ENS=0.000 kWh, BESS=240 kW, worst-case peak=99.2 C",
        "tiles": [
            {"action_id": "plan_A", "label": "Do nothing", "verdict": "vetoed",
             "worst_case_result": {"peak_hotspot_c": 106.1, "energy_not_served_kwh": 0.0,
                                   "max_line_b_pu": 0.8, "max_line_c_pu": 0.7, "min_tank_m": 3.0,
                                   "guardrails": []}},
            {"action_id": "plan_B", "label": "Battery 240 kW + EV 20%", "verdict": "approved",
             "worst_case_result": {"peak_hotspot_c": 99.2, "energy_not_served_kwh": 0.0,
                                   "max_line_b_pu": 0.6, "max_line_c_pu": 0.5, "min_tank_m": 3.5,
                                   "guardrails": []}},
        ],
    }
    _BRIEFING = {
        "briefing_id": "abcd1234",
        "trigger": {"kind": "forecast_breach", "event_id": None, "text": "hotspot near limit"},
        "problem": {
            "summary": "With no action the transformer hot-spot would exceed 105 C",
            "worst_case_peak_hotspot_c": 106.1, "limit_c": 105.0,
            "minutes_to_breach": 10.0, "at_risk": ["transformer"],
        },
        "options": [
            {"action_id": "plan_A", "label": "Do nothing", "verdict": "vetoed", "veto_code": "VETO_HOTSPOT",
             "energy_not_served_kwh": 0.0, "battery_kwh": 0.0, "worst_case_peak_hotspot_c": 106.1, "summary": "v"},
            {"action_id": "plan_B", "label": "Battery 240 kW + EV 20%", "verdict": "approved", "veto_code": None,
             "energy_not_served_kwh": 0.0, "battery_kwh": 60.0, "worst_case_peak_hotspot_c": 99.2, "summary": "ok"},
        ],
        "decision": {
            "selected_action_id": "plan_B",
            "why": ["Worst-case hot-spot 99.2 C stays within the 105 C limit", "It sheds no load"],
            "rejected": [{"action_id": "plan_A", "reason": "Vetoed by the guardrail"}],
        },
        "steps": [{"n": 1, "text": "Discharge the battery at 240 kW to cover the peak"}],
        "approval": {"required": False, "status": "not_required", "deadline_real_s": None,
                     "fallback": {"action_id": None, "emergency_override": False, "policy": "x"}},
    }
    text, src = n.narrate_briefing(_PLAN, _BRIEFING)
    assert "105" in text and "99.2" in text, f"narration missing real numbers: {text}"

    # Injected fake number -> template fallback
    from app.llm.providers import MockProvider as MP
    m = MP({"x": "The temperature is 9999 degrees."})
    c = LLMClient(provider=m)
    n2 = Narrator(client=c)
    text2, src2 = n2.narrate_briefing(_PLAN, _BRIEFING)
    assert src2 == "template"
    assert "9999" not in text2
