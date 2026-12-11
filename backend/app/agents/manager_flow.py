import asyncio
import secrets
import logging
from app.agents.briefing import build_briefing, render_telegram, requires_approval, pick_fallback, candidates

log = logging.getLogger("aegis.manager")


async def dispatch_briefing_telegram(
    approval_obj,
    briefing: dict,
    *,
    approvals,
    telegram,
    push,
    source_name: str = "manual_event",
    need: bool = True,
    plan_id: str | None = None,
    on_telegram_done=None,
) -> dict:
    """Send the Telegram briefing (idempotent) and start the 90s timer ONLY after delivery finishes.

    Protects the 90s decision window from slow Wi-Fi / Telegram network delays as well
    as frontend 8-stage pipeline animation time.
    """
    bid = briefing["briefing_id"]
    if approval_obj is not None:
        if approval_obj.telegram_dispatched or approval_obj.status != "pending":
            return {
                "ok": bool(briefing.get("telegram_ok")),
                "already_dispatched": True,
                "expires_at": approval_obj.expires_at,
                "telegram_ok": bool(briefing.get("telegram_ok")),
                "telegram_warning": approval_obj.telegram_warning or briefing.get("telegram_warning"),
            }
        approval_obj.telegram_dispatched = True
        if approval_obj.deferred_safety_task and not approval_obj.deferred_safety_task.done():
            approval_obj.deferred_safety_task.cancel()
            approval_obj.deferred_safety_task = None

    telegram_result = None
    telegram_ok = False
    telegram_warning = None

    if telegram:
        try:
            try:
                telegram_result = await telegram.send_briefing(
                    render_telegram(briefing), bid, need, source=source_name,
                )
            except TypeError:
                telegram_result = await telegram.send_briefing(
                    render_telegram(briefing), bid, need,
                )
            telegram_ok = bool(
                telegram_result is not None
                and (telegram_result.get("ok", True) if isinstance(telegram_result, dict) else True)
            )
            log.info(
                "TELEGRAM_SEND source=%s briefing_id=%s plan_id=%s need=%s response=%s",
                source_name, bid, plan_id or briefing.get("replay_id"), need, telegram_result,
            )
            if isinstance(telegram_result, dict) and telegram_result.get("ok") and telegram_result.get("result"):
                msg_id = telegram_result["result"]["message_id"]
                briefing["telegram_message_id"] = msg_id
                if approval_obj is not None:
                    approval_obj.telegram_message_id = msg_id
            elif telegram_result is None or (isinstance(telegram_result, dict) and not telegram_result.get("ok", True)):
                telegram_warning = f"Telegram delivery did not succeed (response={telegram_result})"
        except Exception as exc:
            log.exception(
                "TELEGRAM_SEND_FAILED source=%s briefing_id=%s plan_id=%s error=%r",
                source_name, bid, plan_id or briefing.get("replay_id"), exc,
            )
            telegram_warning = f"Telegram error: {exc}"

        if telegram_warning:
            briefing["telegram_ok"] = False
            briefing["telegram_warning"] = telegram_warning
            if approval_obj is not None:
                approval_obj.telegram_warning = telegram_warning
            await push({
                "id": f"tg_warn_{bid}",
                "t_sim_min": briefing["created_sim_min"],
                "kind": "info",
                "severity": "warning",
                "text": f"Telegram briefing #{bid} failed to send: {telegram_warning}",
                "briefing": None,
            })
        else:
            briefing["telegram_ok"] = bool(telegram_ok)
            briefing["telegram_warning"] = None
            if approval_obj is not None:
                approval_obj.telegram_warning = None

    briefing["telegram_deferred"] = False

    # Start or reset the 90s approval countdown ONLY AFTER Telegram delivery completes
    if approval_obj is not None and approval_obj.status == "pending":
        await approvals.start_timer(bid, approval_obj.deadline_s)
        briefing["approval"]["expires_at"] = approval_obj.expires_at
        briefing["approval"]["deadline_real_s"] = approval_obj.deadline_s

    if on_telegram_done is not None:
        try:
            await on_telegram_done(bid)
        except Exception:
            pass

    return {
        "ok": True if telegram is None else bool(briefing.get("telegram_ok")),
        "already_dispatched": False,
        "expires_at": approval_obj.expires_at if approval_obj else None,
        "telegram_ok": bool(briefing.get("telegram_ok")),
        "telegram_disabled": telegram is None,
        "telegram_warning": briefing.get("telegram_warning"),
    }


async def raise_briefing(plan: dict, *, approvals, telegram, push, execute, trigger: dict,
                         minutes_to_breach: float | None, outage_active: bool, deadline_real_s: float = 90.0,
                         force_approval: bool = False, on_telegram_done=None,
                         defer_telegram: bool = False) -> dict:
    """Glue: decide if the manager must approve, open the approval, build and publish the briefing, notify Telegram.

    If force_approval is True (manual events), always require manager approval with Approve/Reject buttons,
    even when no limit breach is predicted.
    If defer_telegram is True (UI 8-stage playback mode), Telegram delivery and the 90s timer are
    held until `dispatch_briefing_telegram` runs after all 8 pipeline stages finish in the UI.
    """
    sel = next((t for t in candidates(plan["tiles"]) if t["action_id"] == plan["selected_action_id"]), None)
    need = bool(force_approval) or (bool(sel) and requires_approval(sel["parameters"], outage_active))
    fb, emergency = pick_fallback(
        plan["tiles"],
        outage_active,
        minutes_to_breach,
        exclude_action_id=sel["action_id"] if sel else None,
    )
    a = None
    if need:
        a = await approvals.open(
            sel["action_id"] if sel else "HOLD_ESCALATE",
            fb["action_id"] if fb else None,
            emergency,
            deadline_real_s,
            source=trigger.get("source", "autonomous"),
            plan_id=plan.get("replay_id"),
            defer_timer=bool(defer_telegram),
        )
        bid = a.briefing_id
    else:
        bid = secrets.token_hex(4)
    b = build_briefing(
        plan,
        trigger=trigger,
        minutes_to_breach=minutes_to_breach,
        outage_active=outage_active,
        deadline_real_s=deadline_real_s,
        channels=["dashboard"] + (["telegram"] if telegram else []),
        briefing_id=bid,
    )
    if need:
        b["approval"]["required"] = True
        b["approval"]["status"] = "pending"
        b["approval"]["deadline_real_s"] = deadline_real_s
        if a is not None:
            b["approval"]["expires_at"] = a.expires_at
            b["approval"]["plan_id"] = a.plan_id
    await push({
        "id": f"m_{bid}",
        "t_sim_min": b["created_sim_min"],
        "kind": "briefing",
        "severity": "critical" if need else "info",
        "text": b["problem"]["summary"],
        "briefing": b,
    })

    b["telegram_ok"] = False
    b["telegram_warning"] = None
    b["telegram_deferred"] = bool(defer_telegram and need)
    source_name = trigger.get("source", "autonomous")

    if defer_telegram and need and a is not None:
        # Safety watchdog if the browser tab disconnects mid-8-stage animation
        async def _deferred_safety() -> None:
            try:
                await asyncio.sleep(max(120.0, float(deadline_real_s)))
            except asyncio.CancelledError:
                return
            if a.status == "pending" and not a.telegram_dispatched:
                await dispatch_briefing_telegram(
                    a, b,
                    approvals=approvals,
                    telegram=telegram,
                    push=push,
                    source_name=source_name,
                    need=need,
                    plan_id=plan.get("replay_id"),
                    on_telegram_done=on_telegram_done,
                )

        a.deferred_safety_task = asyncio.create_task(_deferred_safety())
    elif telegram:
        tg_task = asyncio.create_task(
            dispatch_briefing_telegram(
                a, b,
                approvals=approvals,
                telegram=telegram,
                push=push,
                source_name=source_name,
                need=need,
                plan_id=plan.get("replay_id"),
                on_telegram_done=on_telegram_done,
            )
        )
        try:
            await asyncio.wait_for(asyncio.shield(tg_task), timeout=0.25)
        except asyncio.TimeoutError:
            b["telegram_ok"] = True  # still sending cleanly in background; timer resets on completion

    if sel and not need:
        await execute(sel["action_id"], "auto_no_approval_needed")
    return b


async def notify_manager_for_plan(plan: dict, *, approvals, telegram, push, execute, trigger: dict,
                                   minutes_to_breach: float | None, outage_active: bool,
                                   deadline_real_s: float = 90.0, source: str = "unknown",
                                   on_telegram_done=None, defer_telegram: bool = False) -> dict:
    """Notify manager via Telegram for a plan.

    Manual events (source != "autonomous") ALWAYS send a briefing with Approve/Reject,
    even when no limit breach is predicted. No silent skips.

    If there is already a pending approval for the selected action, it is superseded
    (cancelled) so the new manual event takes precedence.

    Works while the sim is paused — does not check sim_running.
    """
    # For manual events, always force approval so the manager gets Approve/Reject buttons
    force_approval = (source != "autonomous")

    # Manual events supersede ALL older pending approvals cleanly
    if source == "manual_event":
        await approvals.supersede_all_pending()

    return await raise_briefing(
        plan,
        approvals=approvals,
        telegram=telegram,
        push=push,
        execute=execute,
        trigger={**trigger, "source": source},
        minutes_to_breach=minutes_to_breach,
        outage_active=outage_active,
        deadline_real_s=deadline_real_s,
        force_approval=force_approval,
        on_telegram_done=on_telegram_done,
        defer_telegram=defer_telegram,
    )
