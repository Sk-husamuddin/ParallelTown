import asyncio, httpx, json
from app.agents.briefing import build_briefing, render_telegram, requires_approval, pick_fallback
from app.approvals.service import ApprovalService, APPROVED, REJECTED, TIMED_OUT
from app.notify.telegram import TelegramClient
from tests.plan_fixtures import heatwave_plan, blackout_plan

def hw(): return build_briefing(heatwave_plan(), trigger={"kind": "forecast_breach", "text": "Heatwave pushes the transformer toward its limit"},
                                 minutes_to_breach=6.0, outage_active=False, deadline_real_s=90, channels=["dashboard", "telegram"], briefing_id="a1b2c3d4")
def bo(): return build_briefing(blackout_plan(), trigger={"kind": "event", "event_id": "blackout", "text": "Utility supply lost"},
                                 minutes_to_breach=0.0, outage_active=True, deadline_real_s=90, channels=["dashboard", "telegram"], briefing_id="e5f6a7b8")

def test_heatwave_briefing_explains_problem_choice_and_steps():
    b = hw()
    assert "108.9" in b["problem"]["summary"] and b["decision"]["selected_action_id"] == "plan_E"
    assert any("23.0" in w for w in b["decision"]["why"])
    assert {r["action_id"] for r in b["decision"]["rejected"]} == {"plan_A", "plan_B", "plan_C", "plan_D", "plan_F", "plan_G"}
    assert b["steps"][0]["text"].startswith("Discharge the battery at 240") and b["approval"]["status"] == "not_required"
def test_blackout_needs_approval_and_has_emergency_fallback():
    b = bo()
    assert b["approval"]["required"] and b["approval"]["status"] == "pending"
    assert b["approval"]["fallback"] == {"action_id": "plan_C", "emergency_override": True, "policy": b["approval"]["fallback"]["policy"]}
    assert any("VETO_SUPPLY_SHORTFALL" in r["reason"] for r in b["decision"]["rejected"])
def test_tier1_is_never_in_any_step():
    for b in (hw(), bo()): assert not any("hospital" in s["text"].lower() and "curtail" in s["text"].lower().replace("never curtailed", "") for s in b["steps"])
def test_fallback_prefers_plan_that_needs_no_approval():
    plan = heatwave_plan(); fb, emergency = pick_fallback(plan["tiles"], False, 6.0)
    assert fb["action_id"] == "plan_E" and emergency is False
def test_telegram_text_has_all_sections_and_fits_limit():
    t = render_telegram(bo())
    assert all(x in t for x in ("Problem", "Options weighed", "Decision: plan_C", "Steps", "Your approval is needed", "90 s")) and len(t) <= 3500

def run(coro): return asyncio.run(coro)
def make_service(log):
    async def execute(action_id, reason, **kwargs): log.append((action_id, reason))
    return ApprovalService(execute)
def test_manager_approves_and_second_answer_is_ignored():
    async def go():
        log = []; s = make_service(log); a = await s.open("plan_C", "plan_C", True, 5.0)
        assert await s.respond(a.briefing_id, True, "dashboard") == APPROVED
        assert await s.respond(a.briefing_id, False, "telegram:1") == "ignored"
        assert log == [("plan_C", "manager_approved")]
    run(go())
def test_manager_rejects_sends_rebrief_not_auto_fallback():
    """Reject should NOT auto-execute fallback. It should send a re-brief and keep state unchanged."""
    async def go():
        log = []; s = make_service(log); a = await s.open("plan_C", "plan_E", False, 5.0)
        assert await s.respond(a.briefing_id, False, "telegram:1") == "rejected_rebrief"
        # No action should be executed yet - fallback requires another approval (via on_change callback)
        assert log == []
        # The original approval is now resolved
        assert a.status == "rejected_rebrief"
    run(go())
def test_no_reply_means_agent_acts_after_deadline():
    async def go():
        log = []; s = make_service(log); a = await s.open("plan_C", "plan_C", True, 0.05)
        await asyncio.sleep(0.15)
        assert a.status == TIMED_OUT and log == [("plan_C", "timeout_emergency")]
        assert await s.respond(a.briefing_id, True, "late") == "ignored"           # a late answer cannot re-run the action
    run(go())
def test_reply_cancels_the_timer():
    async def go():
        log = []; s = make_service(log); a = await s.open("plan_C", "plan_C", True, 0.1)
        await s.respond(a.briefing_id, True, "dashboard"); await asyncio.sleep(0.25)
        assert len(log) == 1
    run(go())

def test_telegram_sends_keyboard_and_only_manager_can_decide():
    sent = []
    def handler(req):
        body = json.loads(req.content); sent.append((req.url.path.rsplit("/", 1)[1], body)); return httpx.Response(200, json={"ok": True, "result": {"message_id": 7}})
    async def go():
        tg = TelegramClient("TOKEN", "111", transport=httpx.MockTransport(handler))
        await tg.send_briefing("hello", "a1b2c3d4", True)
        kb = sent[0][1]["reply_markup"]["inline_keyboard"][0]
        assert kb[0]["callback_data"] == "a:a1b2c3d4:y" and kb[1]["callback_data"] == "a:a1b2c3d4:n"
        calls = []
        async def on_decision(bid, ok, who): calls.append((bid, ok, who)); return "approved_executed"
        await tg.handle_update({"callback_query": {"id": "q1", "from": {"id": 999}, "data": "a:a1b2c3d4:y"}}, on_decision)   # stranger
        assert calls == [] and sent[-1][1]["text"] == "Not authorised"
        await tg.handle_update({"callback_query": {"id": "q2", "from": {"id": 111}, "data": "a:a1b2c3d4:y"}}, on_decision)   # manager
        assert calls == [("a1b2c3d4", True, "telegram:111")]
    run(go())
def test_telegram_failure_never_raises():
    async def go():
        tg = TelegramClient("TOKEN", "111", transport=httpx.MockTransport(lambda r: (_ for _ in ()).throw(httpx.ConnectError("offline"))))
        assert await tg.send_text("x") is None
    run(go())

from app.agents.manager_flow import raise_briefing
class FakeTelegram:
    def __init__(self): self.sent = []
    async def send_briefing(self, text, bid, need): self.sent.append((bid, need, text))
def test_routine_plan_is_applied_immediately_and_manager_is_informed():
    async def go():
        log, pushed, tg = [], [], FakeTelegram()
        svc = make_service(log)
        async def push(m): pushed.append(m)
        async def execute(aid, reason, **kwargs): log.append((aid, reason))
        b = await raise_briefing(heatwave_plan(), approvals=svc, telegram=tg, push=push, execute=execute,
                                 trigger={"kind": "forecast_breach", "text": "Heatwave"}, minutes_to_breach=6.0, outage_active=False)
        assert log == [("plan_E", "auto_no_approval_needed")] and tg.sent[0][1] is False and pushed[0]["kind"] == "briefing"
    run(go())
def test_blackout_waits_for_manager_then_agent_acts_on_its_own():
    async def go():
        log, pushed, tg = [], [], FakeTelegram()
        async def execute(aid, reason, **kwargs): log.append((aid, reason))
        svc = ApprovalService(execute)
        async def push(m): pushed.append(m)
        b = await raise_briefing(blackout_plan(), approvals=svc, telegram=tg, push=push, execute=execute, deadline_real_s=0.05,
                                 trigger={"kind": "event", "event_id": "blackout", "text": "Utility lost"}, minutes_to_breach=0.0, outage_active=True)
        assert log == [] and tg.sent[0][1] is True and b["approval"]["status"] == "pending"      # nothing runs while waiting
        await asyncio.sleep(0.15)
        assert log == [("plan_C", "timeout_emergency")]                                          # agent acted after the deadline
    run(go())

def test_poller_backs_off_when_offline():
    calls = []
    def handler(req): calls.append(1); raise httpx.ConnectError("offline")
    async def go():
        tg = TelegramClient("TOKEN", "111", transport=httpx.MockTransport(handler))
        async def on_decision(*a): return "ignored"
        t = asyncio.create_task(tg.poll_forever(on_decision)); await asyncio.sleep(0.4); t.cancel()
        assert len(calls) <= 2                                           # one attempt, then it waits 3 s
    run(go())
def test_poller_delivers_manager_tap_end_to_end():
    log = []; state = {"served": False}
    def handler(req):
        m = req.url.path.rsplit("/", 1)[1]
        if m == "getUpdates" and not state["served"]:
            state["served"] = True
            return httpx.Response(200, json={"ok": True, "result": [{"update_id": 5, "callback_query": {"id": "q", "from": {"id": 111}, "data": "a:e5f6a7b8:y"}}]})
        return httpx.Response(200, json={"ok": True, "result": []})
    async def go():
        async def execute(aid, reason, **kwargs): log.append((aid, reason))
        svc = ApprovalService(execute); a = await svc.open("plan_C", "plan_C", True, 5.0); a.briefing_id = "e5f6a7b8"; svc._items = {"e5f6a7b8": a}
        tg = TelegramClient("TOKEN", "111", transport=httpx.MockTransport(handler))
        t = asyncio.create_task(tg.poll_forever(svc.respond)); await asyncio.sleep(0.3); t.cancel()
        assert log == [("plan_C", "manager_approved")] and tg._offset == 6
    run(go())
