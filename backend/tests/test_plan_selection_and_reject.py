"""Tests verifying plan_A do-nothing anchoring, distinct plan selection across scenarios, and fallback/reject behavior."""
from fastapi.testclient import TestClient

from app.main import app, get_clock
from app.agents.briefing import pick_fallback
from app.engine.sim import Engine
from app.planner import build_tiles, DEFAULT_CANDIDATES
from tests.test_planner import SCENARIO_PARAMS

client = TestClient(app)


def test_plan_a_is_do_nothing_and_crisis_scenarios_select_non_plan_a():
    # Baseline selects plan_A (Do nothing) with zero ENS
    base_res = build_tiles(Engine("baseline", SCENARIO_PARAMS["baseline"]).snapshot(), 42, DEFAULT_CANDIDATES, False)
    assert base_res["tiles"][0]["action_id"] == "plan_A"
    assert base_res["tiles"][0]["label"] == "Do nothing"
    assert base_res["selected_action_id"] == "plan_A"

    # Crisis scenarios where do-nothing fails should veto plan_A and pick plan_B+
    for sid in ("heatwave", "storm", "blackout", "line_b_fault"):
        res = build_tiles(Engine(sid, SCENARIO_PARAMS[sid]).snapshot(), 42, DEFAULT_CANDIDATES, False)
        assert res["tiles"][0]["action_id"] == "plan_A"
        assert res["tiles"][0]["verdict"] == "vetoed", f"{sid} should veto do-nothing at plan_A"
        assert res["selected_action_id"] != "plan_A", f"{sid} must not select vetoed plan_A"
        assert res["selected_tile"]["verdict"] == "approved"


def test_pick_fallback_excludes_rejected_selected_action():
    res = build_tiles(Engine("heatwave", SCENARIO_PARAMS["heatwave"]).snapshot(), 42, DEFAULT_CANDIDATES, False)
    sel_id = res["selected_action_id"]
    fb, _ = pick_fallback(res["tiles"], outage_active=False, minutes_to_breach=10.0, exclude_action_id=sel_id)
    assert fb is not None
    assert fb["action_id"] != sel_id
    assert fb["verdict"] == "approved"


def test_clock_resume_and_approval_respond_endpoints():
    client.post("/reset", params={"scenario_id": "baseline", "start_hour": 10.0, "seed": 42})
    clock = get_clock("default")
    clock.freeze_for_decision()
    assert clock.running is False

    r_resume = client.post("/clock/resume")
    assert r_resume.status_code == 200
    assert r_resume.json()["sim_running"] is True
    assert clock.running is True

    # Unknown briefing responds cleanly with ignored status (never 500)
    r_resp = client.post("/approvals/deadbeef/respond", json={"approved": False, "responded_by": "dashboard"})
    assert r_resp.status_code == 200
    assert r_resp.json()["status"] == "ignored"

