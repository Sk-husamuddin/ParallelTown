import asyncio
import logging
import secrets
import time
from dataclasses import dataclass, field
from typing import Any, Callable

log = logging.getLogger("aegis.approvals")

PENDING = "pending"
EXECUTING = "executing"
APPROVED = "approved_executed"
REJECTED = "rejected_rebrief"
REJECTED_REBRIEF = "rejected_rebrief"
TIMED_OUT = "timed_out_fallback_executed"
SUPERSEDED = "superseded"
EXPIRED = "expired"
EXECUTED = "executed"
REBRIEF = "rebrief"


@dataclass
class Approval:
    briefing_id: str
    action_id: str
    fallback_action_id: str | None
    emergency_override: bool
    deadline_s: float
    plan_id: str | None = None
    status: str = PENDING
    responded_by: str | None = None
    task: asyncio.Task | None = field(default=None, repr=False)
    created_at: float = field(default_factory=time.time)
    expires_at: float | None = None
    source: str = "autonomous"  # "autonomous" | "manual_event" | "fallback_rebrief"
    telegram_message_id: int | None = None
    telegram_warning: str | None = None
    message: str | None = None
    rebrief_briefing_id: str | None = None


class ApprovalService:
    """Single source of truth for approval lifecycle.

    Dashboard buttons, Telegram callbacks, and the 90 s timeout watcher all
    transition records exclusively through `resolve_approval` / timeout logic.
    State transitions:
      pending -> executing -> approved_executed
      pending -> rejected_rebrief (triggers new 90 s re-brief record)
      pending -> timed_out_fallback_executed (runs backup plan after 90 s)
      pending -> superseded (replaced by newer manual event)
    """

    def __init__(self, execute: Callable, on_change: Callable | None = None) -> None:
        self._execute = execute
        self._on_change = on_change
        self._items: dict[str, Approval] = {}

    async def open(
        self,
        action_id: str,
        fallback_action_id: str | None,
        emergency_override: bool,
        deadline_s: float,
        source: str = "autonomous",
        plan_id: str | None = None,
    ) -> Approval:
        now = time.time()
        a = Approval(
            briefing_id=secrets.token_hex(4),
            action_id=action_id,
            fallback_action_id=fallback_action_id,
            emergency_override=emergency_override,
            deadline_s=float(deadline_s),
            plan_id=plan_id,
            created_at=now,
            expires_at=now + float(deadline_s),
            source=source,
            message=f"Awaiting manager approval for {action_id}",
        )
        self._items[a.briefing_id] = a
        a.task = asyncio.create_task(self._watch(a))
        return a

    def get(self, briefing_id: str) -> Approval | None:
        return self._items.get(briefing_id)

    def all_items(self) -> list[Approval]:
        return list(self._items.values())

    def latest_pending(self) -> Approval | None:
        pending = [a for a in self._items.values() if a.status == PENDING]
        if not pending:
            return None
        return max(pending, key=lambda x: x.created_at)

    def pending_for_action(self, action_id: str) -> Approval | None:
        return next(
            (a for a in self._items.values() if a.status == PENDING and a.action_id == action_id),
            None,
        )

    def get_state(self, briefing_id: str) -> dict[str, Any] | None:
        """Return structured approval state for polling and WS reconnect."""
        a = self._items.get(briefing_id)
        if a is None:
            return None
        remaining = 0.0
        if a.status == PENDING and a.expires_at is not None:
            remaining = max(0.0, a.expires_at - time.time())
        return {
            "briefing_id": a.briefing_id,
            "plan_id": a.plan_id,
            "action_id": a.action_id,
            "backup_plan_id": a.fallback_action_id,
            "fallback_action_id": a.fallback_action_id,
            "source": a.source,
            "status": a.status,
            "responded_by": a.responded_by,
            "created_at": a.created_at,
            "expires_at": a.expires_at,
            "deadline_real_s": remaining,
            "emergency_override": a.emergency_override,
            "telegram_message_id": a.telegram_message_id,
            "telegram_warning": a.telegram_warning,
            "message": a.message,
            "rebrief_briefing_id": a.rebrief_briefing_id,
        }

    async def supersede_all_pending(self, exclude_briefing_id: str | None = None) -> list[Approval]:
        """Mark all older pending approvals as superseded and notify listeners."""
        superseded_list: list[Approval] = []
        for a in list(self._items.values()):
            if a.status == PENDING and a.briefing_id != exclude_briefing_id:
                if a.task and not a.task.done():
                    a.task.cancel()
                a.status = SUPERSEDED
                a.responded_by = "system"
                a.message = "Superseded by newer event"
                superseded_list.append(a)
                if self._on_change:
                    await self._on_change(a)
        return superseded_list

    async def resolve_approval(
        self,
        briefing_id: str,
        approved: bool,
        who: str,
        source: str = "dashboard",
    ) -> dict[str, Any]:
        """THE single idempotent decision handler for dashboard, Telegram, and callbacks."""
        a = self._items.get(briefing_id)
        if a is None:
            return {
                "status": "already_resolved",
                "already_resolved": True,
                "current_status": None,
                "briefing_id": briefing_id,
                "plan_id": None,
                "executed_action_id": None,
            }

        # Idempotent guard: double taps or late clicks never re-execute
        if a.status != PENDING:
            log.info(
                "resolve_approval briefing_id=%s source=%s approved=%s who=%s outcome=already_resolved current_status=%s",
                briefing_id, source, approved, who, a.status,
            )
            return {
                "status": "already_resolved",
                "already_resolved": True,
                "current_status": a.status,
                "briefing_id": a.briefing_id,
                "plan_id": a.plan_id,
                "executed_action_id": None,
            }

        if a.task and not a.task.done():
            a.task.cancel()
        a.responded_by = who

        if approved:
            a.status = EXECUTING
            a.message = f"Executing {a.action_id}…"
            if self._on_change:
                await self._on_change(a)

            if a.action_id and a.action_id != "HOLD_ESCALATE":
                await self._execute(
                    a.action_id,
                    "manager_approved",
                    briefing_id=a.briefing_id,
                    plan_id=a.plan_id,
                )

            a.status = APPROVED
            a.message = (
                f"Approved by {who} ({source}) — {a.action_id} executed"
                if a.action_id and a.action_id != "HOLD_ESCALATE"
                else f"Acknowledged by {who} ({source}) — holding grid state"
            )
            log.info(
                "resolve_approval briefing_id=%s source=%s approved=%s who=%s outcome=%s plan_id=%s action_id=%s",
                a.briefing_id, source, approved, who, a.status, a.plan_id, a.action_id,
            )
            if self._on_change:
                await self._on_change(a)

            return {
                "status": a.status,
                "already_resolved": False,
                "current_status": a.status,
                "briefing_id": a.briefing_id,
                "plan_id": a.plan_id,
                "executed_action_id": a.action_id if a.action_id != "HOLD_ESCALATE" else None,
            }

        # Reject: do NOT execute any plan; transition to rejected_rebrief
        a.status = REJECTED_REBRIEF
        a.message = f"Rejected by {who} ({source}) — re-brief sent to manager"
        log.info(
            "resolve_approval briefing_id=%s source=%s approved=%s who=%s outcome=%s plan_id=%s",
            a.briefing_id, source, approved, who, a.status, a.plan_id,
        )
        if self._on_change:
            await self._on_change(a)

        return {
            "status": a.status,
            "already_resolved": False,
            "current_status": a.status,
            "briefing_id": a.briefing_id,
            "plan_id": a.plan_id,
            "executed_action_id": None,
        }

    async def respond(self, briefing_id: str, approved: bool, who: str, source: str = "dashboard") -> str:
        """Legacy wrapper delegating to resolve_approval(); returns 'ignored' if already resolved."""
        res = await self.resolve_approval(briefing_id, approved, who, source=source)
        if res.get("already_resolved"):
            return "ignored"
        return str(res["status"])

    async def _watch(self, a: Approval) -> None:
        try:
            await asyncio.sleep(a.deadline_s)
        except asyncio.CancelledError:
            return
        if a.status != PENDING:
            return
        a.status = TIMED_OUT
        a.responded_by = "agent"
        reason = "timeout_emergency" if a.emergency_override else "timeout_fallback"
        a.message = (
            f"Timed out — executed backup {a.fallback_action_id} (timeout fallback)"
            if a.fallback_action_id
            else "Timed out — no safe backup, holding grid state (timeout fallback)"
        )
        if a.fallback_action_id is not None:
            await self._execute(
                a.fallback_action_id,
                reason,
                briefing_id=a.briefing_id,
                plan_id=a.plan_id,
            )
        log.info(
            "resolve_approval briefing_id=%s source=timeout outcome=%s fallback_action_id=%s plan_id=%s",
            a.briefing_id, a.status, a.fallback_action_id, a.plan_id,
        )
        if self._on_change:
            await self._on_change(a)
