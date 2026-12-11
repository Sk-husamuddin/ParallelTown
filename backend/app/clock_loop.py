"""Per-session real-time clock loop + autonomous agent loop.

Each WebSocket session owns a `SessionClock` that:
  * Steps a real `Engine` every real second at `sim_speed` sim-minutes per tick.
  * Runs the shared 8-stage planner & agent pipeline (`run_pipeline_and_brief`)
    for both manual events and autonomous checks, emitting the 8 trace stages
    in order BEFORE sending the Telegram/dashboard briefing.
  * Routes dashboard approvals, Telegram callbacks, and 90 s timeouts through
    the single idempotent `ApprovalService.resolve_approval` function.
  * Preserves the user's `sim_speed` and paused/running state across decision
    freeze/resume.
"""

from __future__ import annotations

import asyncio
import functools
import logging
import secrets
from datetime import datetime
from typing import Any, Callable

from app.engine.sim import Engine
from app.planner import build_tiles, DEFAULT_CANDIDATES
from app.agents.llm_candidates import llm_candidates_enabled
from app.guardrail.rules import HOTSPOT_LIMIT_C, TANK_MIN_M
from app.agents.manager_flow import notify_manager_for_plan
from app.agents.briefing import _key as briefing_rank_key
from app.approvals.service import (
    Approval,
    ApprovalService,
    APPROVED,
    EXECUTING,
    REJECTED_REBRIEF,
    SUPERSEDED,
    TIMED_OUT,
)
from app.notify.telegram import TelegramClient, register_callback_route
from app.replay.store import store_replay
from app.replay.hashing import sha256_hex

log = logging.getLogger("aegis.clock_loop")

# --- Autonomous loop constants -------------------------------------------------
AUTONOMOUS_INTERVAL_SIM_MIN = 10          # re-check triggers at most once per 10 sim-min
HOTSPOT_TRIGGER_MARGIN_C = 5.0            # trigger when hotspot > 100 C (5 C below 105 limit)
TANK_NEAR_MIN_MARGIN = 0.5                # trigger when tank < 2.9 m
LINE_NEAR_LIMIT = 0.90                    # trigger when a feeder > 0.90 pu
BESS_LOW_SOC = 0.25                       # trigger when bess_soc < 0.25
AUTONOMOUS_SEED = 42                      # deterministic autonomous plans


def _do_nothing_action(outage_active: bool) -> dict[str, Any]:
    return {
        "bess_kw": 0.0,
        "ev_throttle_pct": 0.0,
        "cold_storage_curtailed": False,
        "pump_pct": 1.0 if not outage_active else 0.0,
        "homes_curtail_pct": 0.0,
        "school_curtail_pct": 0.0,
        "reroute_to_line_c": False,
    }


def _strip_llm_timing(ev: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(ev, dict):
        return ev
    ex = ev.get("exchange")
    clean_ex = {k: v for k, v in ex.items() if k != "latency_ms"} if isinstance(ex, dict) else ex
    return {**ev, "exchange": clean_ex}


def _plan_hash_input(result: dict, trace: list) -> dict:
    """Build the hash input for a plan result (excludes real timings)."""
    clean_trace = []
    for step in trace:
        clean = {k: v for k, v in step.items() if k != "elapsed_ms"}
        clean_trace.append(clean)
    return {
        "scenario_id": result["scenario_id"],
        "total_candidates_evaluated": result["total_candidates_evaluated"],
        "selected_action_id": result["selected_action_id"],
        "requires_manager_approval": result["requires_manager_approval"],
        "explanation": result.get("explanation", ""),
        "tiles": result["tiles"],
        "llm_evidence": _strip_llm_timing(result.get("llm_evidence")),
        "trace": clean_trace,
    }


class SessionClock:
    """One clock + autonomous loop + unified approval pipeline per session."""

    def __init__(
        self,
        session_id: str,
        scenario_id: str,
        params: dict[str, Any],
        telegram: TelegramClient | None = None,
        telegram_enabled: Callable[[], bool] | None = None,
    ) -> None:
        self.session_id = session_id
        self.eng = Engine(scenario_id, params, seed=AUTONOMOUS_SEED)
        self.speed = 1.0
        self.running = True
        self.frozen_for_decision = False
        self._pre_freeze_running: bool | None = None
        self.seed = AUTONOMOUS_SEED
        self.active_ws_clients = 0
        self.task: asyncio.Task | None = None
        self.telegram = telegram
        self._telegram_enabled = telegram_enabled
        self.last_autonomous_sim_min = -9999.0  # allow immediate first check
        self._approvals = ApprovalService(self._execute, on_change=self._on_approval_change)
        self._push: Callable[[dict], None] | None = None
        self._subscribers: set[Callable[[dict], Any]] = set()
        self._lock = asyncio.Lock()
        self._pipeline_lock = asyncio.Lock()
        self._last_plan: dict[str, Any] | None = None
        self._latest_plan_response: dict[str, Any] | None = None
        self._latest_briefing: dict[str, Any] | None = None
        self._briefings_by_id: dict[str, dict[str, Any]] = {}
        self._plans_by_id: dict[str, dict[str, Any]] = {}

    @property
    def effective_telegram(self) -> TelegramClient | None:
        """Return Telegram client only when global Telegram toggle is enabled."""
        if self.telegram is None:
            return None
        if self._telegram_enabled is not None and not self._telegram_enabled():
            return None
        return self.telegram

    # ------------------------------------------------------------------
    # Session engine access & clock controls
    # ------------------------------------------------------------------
    def snapshot(self) -> dict[str, Any]:
        return self.eng.snapshot()

    def planning_state(self) -> dict[str, Any]:
        """Snapshot augmented with active engine ramp metadata for simulate/plan."""
        st = self.eng.snapshot()
        st["_ambient_target_c"] = self.eng.ambient_target_c
        st["_ambient_ramp_c_per_min"] = self.eng.ambient_ramp_c_per_min
        st["_ev_ramp_kw_per_min"] = self.eng.ev_ramp_kw_per_min
        st["_demand_multiplier"] = self.eng.demand_multiplier
        st["_demand_multiplier_target"] = self.eng.demand_multiplier_target
        st["_storm_target"] = self.eng.storm_target
        return st

    def set_speed(self, speed: float) -> None:
        self.speed = float(speed)

    def set_running(self, running: bool) -> None:
        self.running = running
        if running:
            self.frozen_for_decision = False
            self._pre_freeze_running = None

    def freeze_for_decision(self) -> None:
        """Pause simulation clock while decision is pending, remembering prior paused state."""
        if not self.frozen_for_decision:
            self._pre_freeze_running = self.running
        self.running = False
        self.frozen_for_decision = True

    def resume_after_decision(self) -> None:
        """Restore exact running/paused state and speed once decision resolves."""
        if self.frozen_for_decision:
            self.frozen_for_decision = False
            if self._pre_freeze_running is not None:
                self.running = self._pre_freeze_running
            self._pre_freeze_running = None

    def reset(self, scenario_id: str, params: dict[str, Any], seed: int = AUTONOMOUS_SEED) -> None:
        for item in self._approvals.all_items():
            if item.task and not item.task.done():
                item.task.cancel()
        self.eng = Engine(scenario_id, params, seed=seed)
        self.seed = seed
        self.running = True
        self.frozen_for_decision = False
        self._pre_freeze_running = None
        self.last_autonomous_sim_min = -9999.0
        self._approvals = ApprovalService(self._execute, on_change=self._on_approval_change)
        self._last_plan = None
        self._latest_plan_response = None
        self._latest_briefing = None
        self._briefings_by_id.clear()
        self._plans_by_id.clear()

    # ------------------------------------------------------------------
    # Shared Replay Registration Helper
    # ------------------------------------------------------------------
    def _register_plan_result(
        self,
        state: dict[str, Any],
        result: dict[str, Any],
        trace: list[dict[str, Any]],
        horizon_min: int,
        max_candidates: int,
    ) -> dict[str, Any]:
        """Store plan in replay store and return canonical PlanResponse payload."""
        result_no_trace = {
            k: v for k, v in result.items()
            if k not in ("trace", "_llm_replay_input")
        }
        trace_ms = trace[-1].get("elapsed_ms") if trace else None
        compute_ms = float(trace_ms) if trace_ms is not None else float(result.get("compute_ms", 0.0))
        hash_input = _plan_hash_input(result_no_trace, trace)
        stored_hash = sha256_hex(hash_input)
        replay_id = result["replay_id"]

        replay_record = {
            "scenario_id": state["scenario_id"],
            "state": state,
            "request": {"horizon_min": horizon_min, "max_candidates": max_candidates},
            "seed": result.get("_seed_used", AUTONOMOUS_SEED),
            "selected_action_id": result["selected_action_id"],
            "total_candidates_evaluated": result["total_candidates_evaluated"],
            "requires_manager_approval": result["requires_manager_approval"],
            "explanation": result.get("explanation", ""),
            "candidates": {
                t["action_id"]: t["parameters"]
                for t in result["tiles"]
                if t["action_id"] != "LIVE"
            },
            "tiles": result["tiles"],
            "llm_evidence": result.get("llm_evidence"),
            "llm_replay_input": result.get("_llm_replay_input"),
            "trace": trace,
            "stored_hash": stored_hash,
        }
        store_replay(replay_id, replay_record)
        self._last_plan = result_no_trace
        self._plans_by_id[replay_id] = result_no_trace

        plan_response = {
            "replay_id": replay_id,
            "scenario_id": result["scenario_id"],
            "total_candidates_evaluated": result["total_candidates_evaluated"],
            "compute_ms": round(compute_ms, 2),
            "selected_action_id": result["selected_action_id"],
            "selected_tile": result["selected_tile"],
            "requires_manager_approval": result["requires_manager_approval"],
            "explanation": result.get("explanation", ""),
            "tiles": result["tiles"],
            "llm_evidence": result.get("llm_evidence"),
            "trace": trace,
        }
        self._latest_plan_response = plan_response
        return plan_response

    # ------------------------------------------------------------------
    # /plan via executor (never blocks the WS event loop)
    # ------------------------------------------------------------------
    async def plan_in_executor(self, horizon_min: int, max_candidates: int) -> dict[str, Any]:
        """Run build_tiles in a thread executor and store the replay."""
        state = self.planning_state()
        loop = asyncio.get_event_loop()
        fn = functools.partial(
            build_tiles,
            state,
            self.seed,
            max_candidates,
            True,
            include_llm_candidates=llm_candidates_enabled(for_clock_loop=False),
            event_summary=f"scenario:{state.get('scenario_id', 'baseline')}",
        )
        result = await loop.run_in_executor(None, fn)
        trace = result.pop("trace", None) or []
        plan_response = self._register_plan_result(
            state, result, trace, horizon_min=horizon_min, max_candidates=max_candidates,
        )
        self.freeze_for_decision()
        await self.push_tick(advance=False)
        return plan_response

    # ------------------------------------------------------------------
    # Unified push helper & callback registration
    # ------------------------------------------------------------------
    async def _push_agent_msg(self, msg: dict[str, Any], state_snap: dict[str, Any] | None = None) -> None:
        if msg.get("type") == "state_tick":
            await self._broadcast(msg)
            return
        envelope = {
            "type": "state_tick",
            "sim_running": self.running,
            "sim_speed": self.speed,
            "state": state_snap if state_snap is not None else self.eng.snapshot(),
            "agent_messages": [msg],
        }
        await self._broadcast(envelope)

    def _register_tg_callback(self, briefing_id: str) -> None:
        async def on_tg_decision(cb_bid: str, approved: bool, who: str) -> str:
            res = await self._approvals.resolve_approval(
                briefing_id, approved, who, source="telegram",
            )
            if res.get("already_resolved"):
                return "already_resolved"
            status = res.get("status")
            if status == REJECTED_REBRIEF:
                # Re-brief opened a new pending approval; only resume if none is pending
                if self._approvals.latest_pending() is None:
                    self.resume_after_decision()
            else:
                self.resume_after_decision()
            await self.push_tick(advance=False)
            return str(status)

        register_callback_route(briefing_id, on_tg_decision)

    # ------------------------------------------------------------------
    # Shared 8-stage pipeline for BOTH manual events & autonomous loop
    # ------------------------------------------------------------------
    async def run_pipeline_and_brief(
        self,
        *,
        trigger: dict[str, Any],
        source: str,
        deadline_real_s: float = 90.0,
        defer_telegram: bool = False,
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        """Run the unified 8-stage pipeline, emit ordered stages, then brief."""
        import time
        async with self._pipeline_lock:
            if source == "autonomous" and (
                self.frozen_for_decision or self._approvals.latest_pending() is not None
            ):
                return {}, {}
            state = self.planning_state()
            outage = bool(state.get("outage_active", False))

            use_llm = llm_candidates_enabled(for_clock_loop=(source == "autonomous"))
            event_summary = str(trigger.get("text") or trigger.get("event_id") or state.get("scenario_id") or "")
            loop = asyncio.get_event_loop()
            fn = functools.partial(
                build_tiles,
                state,
                AUTONOMOUS_SEED,
                DEFAULT_CANDIDATES,
                True,
                include_llm_candidates=use_llm,
                event_summary=event_summary,
            )
            result = await loop.run_in_executor(None, fn)
            trace: list[dict[str, Any]] = result.pop("trace", None) or []

            plan_response = self._register_plan_result(
                state, result, trace, horizon_min=15, max_candidates=DEFAULT_CANDIDATES,
            )

            # Emit all 8 stages sequentially in order BEFORE briefing/Telegram
            t_sim_min = float(state.get("timestamp_sim_min", 0.0))
            plan_id = plan_response["replay_id"]
            stage_snap = self.eng.snapshot()
            for step in trace:
                stage_name = step.get("stage", "")
                stage_num = step.get("n", 0)
                detail = step.get("detail", "")
                elapsed = step.get("elapsed_ms", 0)
                await self._push_agent_msg({
                    "id": f"stage_{plan_id}_{stage_num}_{secrets.token_hex(2)}",
                    "t_sim_min": t_sim_min,
                    "kind": "thinking_stage",
                    "severity": "info",
                    "stage": stage_name,
                    "stage_n": stage_num,
                    "plan_id": plan_id,
                    "text": f"Stage {stage_num}/8 [{stage_name}]: {detail} ({elapsed:.0f} ms)",
                    "briefing": None,
                }, state_snap=stage_snap)

            # Compute minutes_to_breach from do-nothing forecast
            minutes_to_breach = None
            do_nothing = _do_nothing_action(outage)
            dn = next((t for t in result["tiles"] if t["parameters"] == do_nothing), None)
            if dn and dn["worst_case_result"]["peak_hotspot_c"] > HOTSPOT_LIMIT_C:
                minutes_to_breach = AUTONOMOUS_INTERVAL_SIM_MIN

            plan_summary = {
                "tiles": result["tiles"],
                "selected_action_id": result["selected_action_id"],
                "replay_id": plan_id,
            }

            b = await notify_manager_for_plan(
                plan_summary,
                approvals=self._approvals,
                telegram=self.effective_telegram,
                push=self._push_agent_msg,
                execute=self._execute,
                trigger=trigger,
                minutes_to_breach=minutes_to_breach,
                outage_active=outage,
                deadline_real_s=deadline_real_s,
                source=source,
                on_telegram_done=self._broadcast_approval_update,
                defer_telegram=defer_telegram,
            )

            bid = b["briefing_id"]
            self._latest_briefing = b
            self._briefings_by_id[bid] = b

            approval_obj = self._approvals.get(bid)
            if approval_obj and b.get("telegram_message_id"):
                approval_obj.telegram_message_id = b["telegram_message_id"]

            if b["approval"]["required"] and b["approval"]["status"] == "pending":
                self._register_tg_callback(bid)
                self.freeze_for_decision()
                await self.push_tick(advance=False)
                await self._broadcast_approval_update(bid)

            return plan_response, b

    # ------------------------------------------------------------------
    # Autonomous loop
    # ------------------------------------------------------------------
    async def _autonomous_tick(self, state: dict[str, Any]) -> None:
        """Check event-driven triggers; if triggered, run shared 8-stage pipeline & brief."""
        if self._approvals.latest_pending() is not None:
            return  # already awaiting a manager decision

        hotspot = state.get("hotspot_c", 0.0)
        tank = state.get("tank_m", 0.0)
        line_b = state.get("line_b_pu", 0.0)
        line_c = state.get("line_c_pu", 0.0)
        bess_soc = state.get("bess_soc", 0.5)
        outage = state.get("outage_active", False)

        triggered = False
        trigger_text = ""
        trigger_kind = "forecast_breach"
        trigger_event_id: str | None = None

        if outage:
            triggered = True
            trigger_text = "Utility supply lost — grid islanded"
            trigger_kind = "event"
            trigger_event_id = "outage"
        elif hotspot > HOTSPOT_LIMIT_C - HOTSPOT_TRIGGER_MARGIN_C:
            triggered = True
            trigger_text = (
                f"Transformer hot-spot {hotspot:.1f} C within "
                f"{HOTSPOT_TRIGGER_MARGIN_C:.0f} C of the {HOTSPOT_LIMIT_C:.0f} C limit"
            )
        elif tank < TANK_MIN_M + TANK_NEAR_MIN_MARGIN:
            triggered = True
            trigger_text = (
                f"Water tank {tank:.2f} m near minimum {TANK_MIN_M:.2f} m"
            )
        elif line_b > LINE_NEAR_LIMIT or line_c > LINE_NEAR_LIMIT:
            triggered = True
            trigger_text = (
                f"Feeder near overload: Line B {line_b:.2f} pu, Line C {line_c:.2f} pu"
            )
        elif bess_soc < BESS_LOW_SOC:
            triggered = True
            trigger_text = (
                f"BESS state of charge {bess_soc:.0%} below {BESS_LOW_SOC:.0%}"
            )

        if not triggered:
            return

        await self.run_pipeline_and_brief(
            trigger={
                "kind": trigger_kind,
                "event_id": trigger_event_id,
                "text": trigger_text,
                "source": "autonomous",
                "t_sim_min": state.get("timestamp_sim_min", 0),
            },
            source="autonomous",
            deadline_real_s=90.0,
        )

    # ------------------------------------------------------------------
    # Approval execution callback (used ONLY by ApprovalService / auto)
    # ------------------------------------------------------------------
    async def _execute(
        self,
        action_id: str,
        reason: str,
        briefing_id: str | None = None,
        plan_id: str | None = None,
    ) -> None:
        """Apply an approved/fallback action to the live engine using the exact plan."""
        async with self._lock:
            state = self.snapshot()
            from app.planner import simulate
            from app.guardrail.rules import evaluate

            target_plan = (self._plans_by_id.get(plan_id) if plan_id else None) or self._last_plan
            if target_plan is None:
                log.warning("_execute aborted: no plan found for action=%s plan_id=%s", action_id, plan_id)
                return
            tile = next(
                (t for t in target_plan["tiles"] if t["action_id"] == action_id),
                None,
            )
            if tile is None:
                log.warning("_execute aborted: action_id=%s not in plan %s", action_id, target_plan.get("replay_id"))
                return
            action = tile["parameters"]
            import_limit_kw = state.get("import_limit_kw", 1000.0)

            traj = simulate(state, action, 15, worst=False)
            bounds_v, traj_v = evaluate(action, traj, state, import_limit_kw=import_limit_kw)
            if not bounds_v.approved or not traj_v.approved:
                log.warning("_execute vetoed during TOCTOU re-validation: %s / %s", bounds_v.code, traj_v.code)
                return

            self.eng.apply_action(action)
            self.eng.step(1.0)
            if self._approvals.latest_pending() is None:
                self.resume_after_decision()

            resolved_snap = self.eng.snapshot()
            label_extra = " (timeout fallback)" if "timeout" in reason else ""
            agent_msgs = [{
                "id": f"a_{secrets.token_hex(4)}",
                "t_sim_min": resolved_snap["timestamp_sim_min"],
                "kind": "auto_action",
                "severity": "info",
                "text": f"Executed {action_id} [{target_plan.get('replay_id', '')}] ({reason}){label_extra}",
                "briefing": None,
            }]
            await self._broadcast({
                "type": "state_tick",
                "sim_running": self.running,
                "sim_speed": self.speed,
                "state": resolved_snap,
                "agent_messages": agent_msgs,
            })

    # ------------------------------------------------------------------
    # Broadcast & Unified _on_approval_change
    # ------------------------------------------------------------------
    async def _broadcast(self, msg: dict) -> None:
        for sub in list(self._subscribers):
            try:
                await sub(msg)
            except Exception:
                self._subscribers.discard(sub)
        if not self._subscribers and self._push and self._push != self._broadcast:
            await self._push(msg)

    async def _broadcast_approval_update(self, briefing_id: str) -> None:
        """Broadcast an approval_update WebSocket message for the given briefing_id."""
        a = self._approvals.get(briefing_id)
        if a is None:
            return
        payload = {
            "type": "approval_update",
            "briefing_id": a.briefing_id,
            "plan_id": a.plan_id,
            "action_id": a.action_id,
            "backup_plan_id": a.fallback_action_id,
            "status": a.status,
            "source": a.source,
            "responded_by": a.responded_by,
            "message": a.message,
            "expires_at": a.expires_at,
            "rebrief_briefing_id": a.rebrief_briefing_id,
            "telegram_warning": a.telegram_warning,
        }
        log.info("WS_BROADCAST approval_update briefing_id=%s status=%s plan_id=%s",
                 a.briefing_id, a.status, a.plan_id)
        await self._broadcast(payload)

    async def _on_approval_change(self, approval: Approval) -> None:
        """Called on every ApprovalService transition (executing/approved/rejected/timeout/superseded)."""
        briefing_id = approval.briefing_id
        hhmm = datetime.now().strftime("%H:%M")
        who = approval.responded_by or "manager"

        # 1. If rejected, create re-brief BEFORE broadcasting so rebrief_briefing_id can be included
        if approval.status == REJECTED_REBRIEF and approval.rebrief_briefing_id is None:
            await self._send_rebrief(approval)

        # 2. If execution finished (approve or timeout), resume clock & broadcast fresh state
        if approval.status in (APPROVED, TIMED_OUT):
            self.resume_after_decision()
            await self._broadcast({
                "type": "state_tick",
                "sim_running": self.running,
                "sim_speed": self.speed,
                "state": self.eng.snapshot(),
                "agent_messages": [],
            })

        # 3. Broadcast approval_update over WS
        await self._broadcast_approval_update(briefing_id)

        # 4. Edit original Telegram message to show final status & remove inline buttons
        tg = self.effective_telegram
        message_id = approval.telegram_message_id
        if tg is not None and message_id and approval.status != EXECUTING:
            if approval.status == APPROVED:
                text = f"✅ Approved {hhmm} ({who}) — Plan {approval.action_id} executed."
            elif approval.status == REJECTED_REBRIEF:
                text = f"❌ Rejected {hhmm} ({who}) — re-briefing."
            elif approval.status == TIMED_OUT:
                fb = approval.fallback_action_id or "none"
                text = f"⏰ Expired {hhmm} — fallback {fb} executed (timeout fallback)."
            elif approval.status == SUPERSEDED:
                text = f"↩️ Superseded {hhmm} by new grid event."
            else:
                text = f"Updated {hhmm}: {approval.status}"

            async def _edit_tg() -> None:
                try:
                    await tg.edit_briefing_status(message_id, text)
                except Exception as exc:
                    log.warning("telegram edit_message failed for %s: %s", briefing_id, exc)

            edit_task = asyncio.create_task(_edit_tg())
            try:
                await asyncio.wait_for(asyncio.shield(edit_task), timeout=0.05)
            except asyncio.TimeoutError:
                pass

    async def _send_rebrief(self, approval: Approval) -> None:
        """Send a re-brief with remaining safe options after rejection."""
        target_plan = (self._plans_by_id.get(approval.plan_id) if approval.plan_id else None) or self._last_plan
        if target_plan is None:
            self.resume_after_decision()
            return

        rejected_id = approval.action_id
        approved_tiles = [
            t for t in target_plan["tiles"]
            if t["action_id"] != "LIVE" and t["verdict"] == "approved" and t["action_id"] != rejected_id
        ]

        tg = self.effective_telegram
        if not approved_tiles:
            self.resume_after_decision()
            if tg:
                try:
                    await tg.send_text(
                        f"❌ Rejected {rejected_id} — no other approved plans available. Holding current grid state."
                    )
                except Exception:
                    pass
            return

        best_alt = min(approved_tiles, key=briefing_rank_key)
        rebrief_plan = {
            "tiles": target_plan["tiles"],
            "selected_action_id": best_alt["action_id"],
            "replay_id": target_plan.get("replay_id", ""),
        }
        state = self.snapshot()
        outage = state.get("outage_active", False)

        try:
            new_b = await notify_manager_for_plan(
                rebrief_plan,
                approvals=self._approvals,
                telegram=tg,
                push=self._push_agent_msg,
                execute=self._execute,
                trigger={
                    "kind": "event",
                    "event_id": None,
                    "text": f"Re-brief after rejecting {rejected_id}",
                    "source": "fallback_rebrief",
                    "t_sim_min": state.get("timestamp_sim_min", 0),
                },
                minutes_to_breach=None,
                outage_active=outage,
                deadline_real_s=90.0,
                source="fallback_rebrief",
            )
            new_bid = new_b["briefing_id"]
            approval.rebrief_briefing_id = new_bid
            self._latest_briefing = new_b
            self._briefings_by_id[new_bid] = new_b
            new_approval = self._approvals.get(new_bid)
            if new_approval and new_b.get("telegram_message_id"):
                new_approval.telegram_message_id = new_b["telegram_message_id"]
            if new_b["approval"]["required"] and new_b["approval"]["status"] == "pending":
                self._register_tg_callback(new_bid)
                await self._broadcast_approval_update(new_bid)
        except Exception as exc:
            log.warning("re-brief failed: %s", exc)
            self.resume_after_decision()
            if tg:
                try:
                    await tg.send_text("❌ Rejected — re-brief failed. Holding current grid state.")
                except Exception:
                    pass

    # ------------------------------------------------------------------
    # WS subscription & main 1 Hz tick loop
    # ------------------------------------------------------------------
    async def add_subscriber(self, push: Callable[[dict], Any]) -> None:
        """Register a WS subscriber, ensure one clock task runs, and send initial tick."""
        self._subscribers.add(push)
        self.active_ws_clients = len(self._subscribers)
        await push({
            "type": "state_tick",
            "sim_running": self.running,
            "sim_speed": self.speed,
            "state": self.eng.snapshot(),
            "agent_messages": [],
        })
        if self.task is None or self.task.done():
            self.task = asyncio.create_task(self.run(self._broadcast))

    def remove_subscriber(self, push: Callable[[dict], Any]) -> None:
        """Remove a WS subscriber and stop the clock loop when none remain."""
        self._subscribers.discard(push)
        self.active_ws_clients = len(self._subscribers)
        if self.active_ws_clients == 0 and self.task is not None and not self.task.done():
            self.task.cancel()
            self.task = None

    async def push_tick(self, advance: bool = False) -> None:
        """Push one state_tick immediately."""
        if advance and self.running:
            self.eng.step(self.speed)
        state = self.eng.snapshot()
        t_min = float(state["timestamp_sim_min"])

        await self._broadcast({
            "type": "state_tick",
            "sim_running": self.running,
            "sim_speed": self.speed,
            "state": state,
            "agent_messages": [],
        })

        if advance and self.running:
            if t_min - self.last_autonomous_sim_min >= AUTONOMOUS_INTERVAL_SIM_MIN:
                self.last_autonomous_sim_min = t_min
                await self._autonomous_tick(state)

    async def run(self, push: Callable[[dict], None]) -> None:
        """Main loop: tick once per real second while WS clients are connected."""
        self._push = push
        while self.active_ws_clients > 0:
            await asyncio.sleep(1.0)
            if self.active_ws_clients <= 0:
                break
            await self.push_tick(advance=self.running)
