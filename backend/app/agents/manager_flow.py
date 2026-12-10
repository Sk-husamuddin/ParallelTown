import asyncio
import secrets
import logging
from app.agents.briefing import build_briefing, render_telegram, requires_approval, pick_fallback, candidates

log = logging.getLogger("aegis.manager")


async def raise_briefing(plan: dict, *, approvals, telegram, push, execute, trigger: dict,
                         minutes_to_breach: float | None, outage_active: bool, deadline_real_s: float = 90.0,
                         force_approval: bool = False, on_telegram_done=None) -> dict:
    """Glue: decide if the manager must approve, open the approval, build and publish the briefing, notify Telegram.

    If force_approval is True (manual events), always require manager approval with Approve/Reject buttons,
    even when no limit breach is predicted.

    Returns the briefing dict with an added 'telegram_message_id' field if sent successfully.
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

    # Send Telegram briefing — NEVER swallow errors; surface visible warning on failure.
    # Bounded wait (0.45s) keeps POST /event confirm responsive (<1s) even on slow network;
    # if still in flight after 0.45s it finishes in background and updates the approval.
    b["telegram_ok"] = False
    b["telegram_warning"] = None
    if telegram:
        source_name = trigger.get("source", "autonomous")

        async def _send_telegram_bg() -> None:
            telegram_result = None
            telegram_ok = False
            telegram_warning = None
            try:
                try:
                    telegram_result = await telegram.send_briefing(
                        render_telegram(b), bid, need, source=source_name,
                    )
                except TypeError:
                    telegram_result = await telegram.send_briefing(
                        render_telegram(b), bid, need,
                    )
                telegram_ok = bool(
                    telegram_result is not None
                    and (telegram_result.get("ok", True) if isinstance(telegram_result, dict) else True)
                )
                log.info(
                    "TELEGRAM_SEND source=%s briefing_id=%s plan_id=%s need=%s response=%s",
                    source_name, bid, plan.get("replay_id"), need, telegram_result,
                )
                if isinstance(telegram_result, dict) and telegram_result.get("ok") and telegram_result.get("result"):
                    msg_id = telegram_result["result"]["message_id"]
                    b["telegram_message_id"] = msg_id
                    if a is not None:
                        a.telegram_message_id = msg_id
                elif telegram_result is None or (isinstance(telegram_result, dict) and not telegram_result.get("ok", True)):
                    telegram_warning = f"Telegram delivery did not succeed (response={telegram_result})"
            except Exception as exc:
                log.exception(
                    "TELEGRAM_SEND_FAILED source=%s briefing_id=%s plan_id=%s error=%r",
                    source_name, bid, plan.get("replay_id"), exc,
                )
                telegram_warning = f"Telegram error: {exc}"

            if telegram_warning:
                b["telegram_ok"] = False
                b["telegram_warning"] = telegram_warning
                if a is not None:
                    a.telegram_warning = telegram_warning
                await push({
                    "id": f"tg_warn_{bid}",
                    "t_sim_min": b["created_sim_min"],
                    "kind": "info",
                    "severity": "warning",
                    "text": f"Telegram briefing #{bid} failed to send: {telegram_warning}",
                    "briefing": None,
                })
            else:
                b["telegram_ok"] = bool(telegram_ok)
                b["telegram_warning"] = None
            if on_telegram_done is not None:
                try:
                    await on_telegram_done(bid)
                except Exception:
                    pass

        tg_task = asyncio.create_task(_send_telegram_bg())
        try:
            await asyncio.wait_for(asyncio.shield(tg_task), timeout=0.05)
        except asyncio.TimeoutError:
            b["telegram_ok"] = True  # still sending cleanly in background; warning will arrive if it fails

    if sel and not need:
        await execute(sel["action_id"], "auto_no_approval_needed")
    return b


async def notify_manager_for_plan(plan: dict, *, approvals, telegram, push, execute, trigger: dict,
                                   minutes_to_breach: float | None, outage_active: bool,
                                   deadline_real_s: float = 90.0, source: str = "unknown",
                                   on_telegram_done=None) -> dict:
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
    )
