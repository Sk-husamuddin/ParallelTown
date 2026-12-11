"""End-to-end verification tests for the unified manual-event & approval flow."""

from __future__ import annotations

import asyncio
import json
import httpx
import pytest
from fastapi.testclient import TestClient

from app.main import app, get_clock
from app.notify.telegram import TelegramClient
from app.replay.store import get_replay


class RecordingTelegram:
    """Fake Telegram client capturing every send & edit call in order."""

    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail
        self.calls: list[dict] = []
        self._msg_id = 100

    async def send_briefing(
        self, text: str, briefing_id: str, approval_needed: bool, source: str | None = None,
    ):
        self.calls.append({
            "method": "send_briefing",
            "briefing_id": briefing_id,
            "approval_needed": approval_needed,
            "source": source,
            "text": text,
        })
        if self.fail:
            return None
        self._msg_id += 1
        return {"ok": True, "result": {"message_id": self._msg_id}}

    async def edit_briefing_status(self, message_id: int, status_text: str):
        self.calls.append({
            "method": "edit_briefing_status",
            "message_id": message_id,
            "status_text": status_text,
        })
        return {"ok": True}

    async def send_text(self, text: str):
        self.calls.append({"method": "send_text", "text": text})
        if self.fail:
            return None
        self._msg_id += 1
        return {"ok": True, "result": {"message_id": self._msg_id}}


@pytest.fixture(autouse=True)
def _force_offline_llm(monkeypatch):
    monkeypatch.setenv("AEGIS_LLM_PROVIDER", "none")
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    monkeypatch.delenv("AEGIS_GROQ_API_KEY", raising=False)


def _fresh_clock(session_id: str, *, telegram=None):
    client = TestClient(app)
    client.post("/reset", params={"scenario_id": "baseline", "start_hour": 10.0, "seed": 42},
                headers={"x-session-id": session_id})
    clock = get_clock(session_id)
    clock.telegram = telegram
    clock._telegram_enabled = (lambda _tg=telegram: _tg is not None)
    clock.set_speed(1.0)
    return client, clock


def test_preview_has_no_side_effects():
    tg = RecordingTelegram()
    client, clock = _fresh_clock("s_preview", telegram=tg)
    before = client.get("/state", headers={"x-session-id": "s_preview"}).json()

    r = client.post("/event", json={"text": "heatwave", "confirmed": False},
                    headers={"x-session-id": "s_preview"})
    assert r.status_code == 200
    data = r.json()
    assert data["modeled"] is True
    assert data["parsed_event_id"] == "heatwave"
    assert tg.calls == []
    assert clock._approvals.all_items() == []
    assert clock.frozen_for_decision is False

    after = client.get("/state", headers={"x-session-id": "s_preview"}).json()
    assert after["ambient_c"] == before["ambient_c"]
    assert after["timestamp_sim_min"] == before["timestamp_sim_min"]


def test_confirm_runs_8_stages_in_order_and_sends_telegram_with_same_plan_id():
    tg = RecordingTelegram()
    client, clock = _fresh_clock("s_stages", telegram=tg)

    events_seen: list[str] = []

    async def fake_sub(msg: dict):
        if msg.get("type") == "state_tick":
            for am in msg.get("agent_messages", []):
                if am.get("kind") == "thinking_stage":
                    events_seen.append(f"stage:{am['stage_n']}:{am['stage']}")
                elif am.get("kind") == "briefing":
                    events_seen.append(f"briefing:{am['briefing']['replay_id']}")

    clock._subscribers.add(fake_sub)
    try:
        r = client.post("/event", json={"text": "heatwave", "confirmed": True},
                        headers={"x-session-id": "s_stages"})
        assert r.status_code == 200
        d = r.json()
        assert d["briefing_id"]
        assert d["plan_id"]
        assert d["expires_at"] is not None
        assert d["telegram_ok"] is True

        # Replay registered immediately under exact plan_id
        assert get_replay(d["plan_id"]) is not None

        # All 8 stages fired in order BEFORE briefing/Telegram
        stage_entries = [x for x in events_seen if x.startswith("stage:")]
        assert len(stage_entries) == 8
        assert stage_entries == [
            "stage:1:detect",
            "stage:2:generate",
            "stage:3:simulate_nominal",
            "stage:4:simulate_worst",
            "stage:5:guardrail",
            "stage:6:rank",
            "stage:7:select",
            "stage:8:approval",
        ]
        assert events_seen[-1] == f"briefing:{d['plan_id']}"

        # Telegram briefing format & plan_id match
        assert len(tg.calls) == 1
        sent = tg.calls[0]
        assert sent["method"] == "send_briefing"
        assert sent["briefing_id"] == d["briefing_id"]
        assert f"ParallelTown Briefing #{d['briefing_id']}" in sent["text"]
        assert d["plan_id"] in sent["text"]
    finally:
        clock._subscribers.discard(fake_sub)


def test_dashboard_approve_and_double_tap_executes_once():
    tg = RecordingTelegram()
    client, clock = _fresh_clock("s_dash_app", telegram=tg)

    r = client.post("/event", json={"text": "storm", "confirmed": True},
                    headers={"x-session-id": "s_dash_app"})
    assert r.status_code == 200
    d = r.json()
    bid = d["briefing_id"]

    r1 = client.post(f"/approvals/{bid}/respond",
                     json={"approved": True, "responded_by": "dashboard"},
                     headers={"x-session-id": "s_dash_app"})
    assert r1.status_code == 200
    assert r1.json()["status"] == "approved_executed"
    assert r1.json()["already_resolved"] is False
    exec_t = r1.json()["state"]["timestamp_sim_min"]

    # Double-tap Approve: idempotent, returns ignored/already_resolved without executing twice
    r2 = client.post(f"/approvals/{bid}/respond",
                     json={"approved": True, "responded_by": "dashboard"},
                     headers={"x-session-id": "s_dash_app"})
    assert r2.status_code == 200
    assert r2.json()["status"] == "ignored"
    assert r2.json()["already_resolved"] is True
    assert r2.json()["state"]["timestamp_sim_min"] == exec_t

    # Telegram message edited cleanly
    edits = [c for c in tg.calls if c["method"] == "edit_briefing_status"]
    assert any("Approved" in e["status_text"] for e in edits)


def test_telegram_callback_approve_executes_and_edits():
    sent_http = []

    def handler(req):
        body = json.loads(req.content)
        sent_http.append((req.url.path.rsplit("/", 1)[1], body))
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 77}})

    tg = TelegramClient("TOKEN", "111", transport=httpx.MockTransport(handler))
    client, clock = _fresh_clock("s_tg_cb", telegram=tg)

    r = client.post("/event", json={"text": "blackout", "confirmed": True},
                    headers={"x-session-id": "s_tg_cb"})
    assert r.status_code == 200
    bid = r.json()["briefing_id"]

    # Invoke Telegram callback via AsyncClient/loop
    outcome = asyncio.run(tg.handle_update({
        "callback_query": {"id": "cb1", "from": {"id": 111}, "data": f"a:{bid}:y"},
    }))
    assert outcome == "approved_executed"
    assert clock._approvals.get(bid).status == "approved_executed"
    assert any(m == "editMessageText" and "Approved" in b["text"] for m, b in sent_http)
    assert any(m == "answerCallbackQuery" and b["text"] == "Recorded" for m, b in sent_http)

    # Second Telegram tap answers "Already resolved"
    outcome2 = asyncio.run(tg.handle_update({
        "callback_query": {"id": "cb2", "from": {"id": 111}, "data": f"a:{bid}:y"},
    }))
    assert outcome2 == "already_resolved"
    assert sent_http[-1][0] == "answerCallbackQuery" and sent_http[-1][1]["text"] == "Already resolved"


def test_reject_sends_rebrief_and_executes_nothing():
    tg = RecordingTelegram()
    client, clock = _fresh_clock("s_reject", telegram=tg)

    r = client.post("/event", json={"text": "heatwave", "confirmed": True},
                    headers={"x-session-id": "s_reject"})
    d = r.json()
    bid = d["briefing_id"]
    snap_before = clock.snapshot()

    rr = client.post(f"/approvals/{bid}/respond",
                     json={"approved": False, "responded_by": "dashboard"},
                     headers={"x-session-id": "s_reject"})
    assert rr.status_code == 200
    rd = rr.json()
    assert rd["status"] == "rejected_rebrief"
    assert rd["executed_action_id"] is None
    # Timestamp did not advance from action execution
    assert rd["state"]["timestamp_sim_min"] == snap_before["timestamp_sim_min"]
    # New re-brief created if backup options exist
    assert rd["rebrief_briefing_id"] is not None
    assert clock._approvals.get(rd["rebrief_briefing_id"]).status == "pending"


def test_timeout_executes_backup_and_labels_timeout_fallback():
    tg = RecordingTelegram()
    client, clock = _fresh_clock("s_timeout", telegram=tg)

    async def scenario():
        plan_res, b = await clock.run_pipeline_and_brief(
            trigger={"kind": "event", "event_id": "heatwave", "text": "Heatwave"},
            source="manual_event",
            deadline_real_s=0.05,
        )
        bid = b["briefing_id"]
        await asyncio.sleep(0.18)
        st = clock._approvals.get(bid)
        assert st.status == "timed_out_fallback_executed"
        assert "timeout fallback" in (st.message or "").lower()
        edits = [c for c in tg.calls if c["method"] == "edit_briefing_status"]
        assert any("Expired" in e["status_text"] for e in edits)

    asyncio.run(scenario())


def test_supersede_older_pending_approval_on_new_manual_event():
    tg = RecordingTelegram()
    client, clock = _fresh_clock("s_sup", telegram=tg)

    r1 = client.post("/event", json={"text": "heatwave", "confirmed": True},
                     headers={"x-session-id": "s_sup"})
    bid1 = r1.json()["briefing_id"]
    assert clock._approvals.get(bid1).status == "pending"

    r2 = client.post("/event", json={"text": "storm", "confirmed": True},
                     headers={"x-session-id": "s_sup"})
    bid2 = r2.json()["briefing_id"]
    assert bid2 != bid1
    assert clock._approvals.get(bid1).status == "superseded"
    assert clock._approvals.get(bid2).status == "pending"
    edits = [c for c in tg.calls if c["method"] == "edit_briefing_status"]
    assert any("Superseded" in e["status_text"] for e in edits)


def test_speed_and_paused_state_preserved_across_freeze_resume():
    tg = RecordingTelegram()
    client, clock = _fresh_clock("s_speed", telegram=tg)
    assert clock.speed == 1.0  # Default stays 1.0, never 12x

    # User sets speed to 5x AND pauses the clock
    clock.set_speed(5.0)
    clock.set_running(False)

    r = client.post("/event", json={"text": "line_b fault", "confirmed": True},
                    headers={"x-session-id": "s_speed"})
    assert r.status_code == 200
    bid = r.json()["briefing_id"]
    assert clock.speed == 5.0
    assert clock.frozen_for_decision is True
    assert clock.running is False

    rr = client.post(f"/approvals/{bid}/respond",
                     json={"approved": True, "responded_by": "dashboard"},
                     headers={"x-session-id": "s_speed"})
    assert rr.status_code == 200
    # Restores EXACT speed (5.0) and paused state (False)
    assert clock.speed == 5.0
    assert clock.running is False
    assert clock.frozen_for_decision is False


def test_telegram_failure_surfaces_warning():
    tg = RecordingTelegram(fail=True)
    client, clock = _fresh_clock("s_tg_fail", telegram=tg)

    r = client.post("/event", json={"text": "heatwave", "confirmed": True},
                    headers={"x-session-id": "s_tg_fail"})
    assert r.status_code == 200
    d = r.json()
    assert d["telegram_ok"] is False
    assert d["telegram_warning"]
    state = client.get(f"/approvals/{d['briefing_id']}",
                       headers={"x-session-id": "s_tg_fail"}).json()
    assert state["telegram_warning"]


def test_deferred_telegram_sends_after_pipeline_and_starts_timer_after_delivery():
    class SlowWifiTelegram(RecordingTelegram):
        async def send_briefing(self, text: str, briefing_id: str, approval_needed: bool, source=None):
            await asyncio.sleep(0.15)
            return await super().send_briefing(text, briefing_id, approval_needed, source=source)

    tg = SlowWifiTelegram()
    client, clock = _fresh_clock("s_defer", telegram=tg)

    # 1. Confirm with defer_telegram=True -> NO Telegram sent yet & timer NOT armed
    r = client.post(
        "/event",
        json={"text": "heatwave", "confirmed": True, "defer_telegram": True},
        headers={"x-session-id": "s_defer"},
    )
    assert r.status_code == 200
    d = r.json()
    bid = d["briefing_id"]
    assert d["telegram_deferred"] is True
    assert d["expires_at"] is None
    assert len(tg.calls) == 0

    st_before = client.get(f"/approvals/{bid}", headers={"x-session-id": "s_defer"}).json()
    assert st_before["timer_armed"] is False
    assert st_before["expires_at"] is None

    # 2. Dispatch after 8 UI stages finish -> sends Telegram over slow Wi-Fi & arms fresh 90s timer AFTER send
    import time as _time
    t_dispatch_start = _time.time()
    disp = client.post(
        f"/approvals/{bid}/dispatch_telegram",
        headers={"x-session-id": "s_defer"},
    )
    assert disp.status_code == 200
    dd = disp.json()
    assert dd["ok"] is True
    assert dd["already_dispatched"] is False
    assert len(tg.calls) == 1
    assert dd["expires_at"] is not None
    # Timer must reflect a fresh 90s starting AFTER the 0.15s slow Wi-Fi delivery
    assert dd["expires_at"] >= t_dispatch_start + 89.9

    # 3. Calling dispatch_telegram a second time is idempotent (no duplicate Telegram)
    disp2 = client.post(
        f"/approvals/{bid}/dispatch_telegram",
        headers={"x-session-id": "s_defer"},
    )
    assert disp2.status_code == 200
    assert disp2.json()["already_dispatched"] is True
    assert len(tg.calls) == 1


def test_global_telegram_switch_defaults_off_and_respects_unlock_code(monkeypatch):
    import app.main as main_mod

    tg = RecordingTelegram()
    tg._polling = False

    async def _start():
        tg._polling = True

    async def _stop():
        tg._polling = False

    tg.start_polling = _start  # type: ignore[attr-defined]
    tg.stop_polling = _stop    # type: ignore[attr-defined]

    monkeypatch.setattr(main_mod, "TELEGRAM", tg)
    monkeypatch.setattr(main_mod, "_TG_TOKEN", "TOK")
    monkeypatch.setattr(main_mod, "_TG_CHAT", "123")
    monkeypatch.setattr(main_mod, "_TELEGRAM_ENABLED", False)
    monkeypatch.setenv("AEGIS_TELEGRAM_UNLOCK_CODE", "demo-secret-99")
    main_mod.CLOCKS.pop("s_tg_switch", None)

    tc = TestClient(main_mod.app)
    tc.post("/reset", params={"scenario_id": "baseline"}, headers={"x-session-id": "s_tg_switch"})

    # 1. Switch defaults to OFF -> /event does NOT send Telegram and does not create warning spam
    r_off = tc.post(
        "/event",
        json={"text": "heatwave", "confirmed": True},
        headers={"x-session-id": "s_tg_switch"},
    )
    assert r_off.status_code == 200
    assert len(tg.calls) == 0
    assert r_off.json()["telegram_warning"] is None

    # 2. Wrong/missing unlock code rejected with 403
    bad = tc.post("/integrations/telegram", json={"enabled": True, "unlock_code": "wrong"})
    assert bad.status_code == 403
    assert main_mod.is_telegram_enabled() is False

    # 3. Valid unlock code turns switch ON and starts polling
    good = tc.post("/integrations/telegram", json={"enabled": True, "unlock_code": "demo-secret-99"})
    assert good.status_code == 200
    assert good.json()["telegram"]["enabled"] is True
    assert tg._polling is True

    r_on = tc.post(
        "/event",
        json={"text": "storm", "confirmed": True},
        headers={"x-session-id": "s_tg_switch"},
    )
    assert r_on.status_code == 200
    assert len(tg.calls) == 1

    # 4. Turning OFF requires no unlock code and stops polling
    off = tc.post("/integrations/telegram", json={"enabled": False})
    assert off.status_code == 200
    assert off.json()["telegram"]["enabled"] is False
    assert tg._polling is False
    main_mod.CLOCKS.pop("s_tg_switch", None)
