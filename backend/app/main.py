import asyncio
import functools
import hmac
import json
import logging
import os
import pathlib
import time
from typing import Any
from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from app import mock_store
from app.schemas.api import StateResponse
from pydantic import BaseModel, ValidationError
from app.engine.sim import Engine
from app.event_parser import handle_event, LLMParser

log = logging.getLogger("aegis.app")
_aegis_root_log = logging.getLogger("aegis")
if not _aegis_root_log.handlers:
    _h = logging.StreamHandler()
    _h.setFormatter(logging.Formatter("%(asctime)s [%(name)s] %(levelname)s: %(message)s"))
    _aegis_root_log.addHandler(_h)
    _aegis_root_log.setLevel(logging.INFO)
    _aegis_root_log.propagate = False

# Last good snapshot per session, used to serve /state in degraded mode when
# Pydantic validation ever fails (never a bare 500 to the UI).
_LAST_GOOD_STATE: dict[str, dict[str, Any]] = {}
from app.planner import build_tiles, DEFAULT_CANDIDATES
from app.scenario_gen import generate
from app.benchmark import run_benchmark
from app.clock_loop import SessionClock, AUTONOMOUS_SEED
from app.agents.manager_flow import dispatch_briefing_telegram, notify_manager_for_plan
from app.agents.briefing import render_telegram
from app.guardrail.rules import (
    evaluate,
    check_action_bounds,
    requires_manager_approval as gr_requires_approval,
)
from app.replay.store import get_session, reset_session, store_replay, get_replay
from app.replay.hashing import sha256_hex
from app.llm.client import (
    build_provider,
    configure_llm,
    get_llm_status,
    load_backend_dotenv,
    _resolve_api_key,
)
from app.llm.interface import LLMUnavailable
from app.llm.providers import GROQ_MODELS, GroqProvider
from app.notify.telegram import TelegramClient, register_callback_route

load_backend_dotenv()


class ApplyRequest(BaseModel):
    replay_id: str
    action_id: str
    manager_approved: bool = False


class ValidateRequest(BaseModel):
    action: dict[str, Any]


class EventRequest(BaseModel):
    text: str
    event_id: str | None = None
    confirmed: bool = False
    defer_telegram: bool = False


class ScenarioGenerateRequest(BaseModel):
    count: int = 10
    boundary_bias: float = 0.85
    seed: int = 42


class BenchmarkRequest(BaseModel):
    suite: str = "v1_core_and_traps"


class SimulateRequest(BaseModel):
    scenario_id: str | None = None
    action: dict[str, Any] | None = None
    horizon_min: int = 15


class LLMConfigRequest(BaseModel):
    provider: str | None = None
    model: str | None = None
    api_key: str | None = None


class TelegramConfigRequest(BaseModel):
    enabled: bool
    unlock_code: str | None = None


class ApprovalRespondRequest(BaseModel):
    approved: bool
    responded_by: str = "dashboard"


app = FastAPI(title="AegisGrid Twin API", version="2.5.0")
_venue_origin = os.environ.get("AEGIS_VENUE_ORIGIN")
_extra_origins = [
    o.strip().rstrip("/")
    for o in os.environ.get("AEGIS_CORS_ORIGINS", "").split(",")
    if o.strip()
]
_cors_origin_regex = os.environ.get("AEGIS_CORS_ORIGIN_REGEX", r"https://.*\.vercel\.app").strip() or None
_cors_origins = list(
    dict.fromkeys(
        [
            "https://paralleltown.vercel.app",
            "http://localhost:5173",
            "http://127.0.0.1:5173",
        ]
        + ([_venue_origin.strip().rstrip("/")] if _venue_origin else [])
        + _extra_origins
    )
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_origin_regex=_cors_origin_regex,
    allow_methods=["*"],
    allow_headers=["*"],
)
MOCKS = mock_store.load_all()


# ----------------------------------------------------------------------
# Contract scenarios for /reset
# ----------------------------------------------------------------------
_CONTRACT = json.loads(pathlib.Path(__file__).resolve().parents[2].joinpath("contract", "api_contract.json").read_text())
SCENARIOS = {s["scenario_id"]: s for s in _CONTRACT["scenarios"]}


# ----------------------------------------------------------------------
# Per-session clock loops (one SessionClock per session_id)
# ----------------------------------------------------------------------
CLOCKS: dict[str, SessionClock] = {}

# Telegram client: disabled (None) when env vars are missing, so the offline
# demo is unaffected.  Dashboard path always works.
_TG_TOKEN = os.environ.get("AEGIS_TELEGRAM_BOT_TOKEN") or os.environ.get("TELEGRAM_BOT_TOKEN")
_TG_CHAT = os.environ.get("AEGIS_TELEGRAM_CHAT_ID") or os.environ.get("TELEGRAM_CHAT_ID")
TELEGRAM = None
if _TG_TOKEN and _TG_CHAT:
    from app.notify.telegram import TelegramClient
    TELEGRAM = TelegramClient(_TG_TOKEN, _TG_CHAT)


def _default_telegram_enabled() -> bool:
    raw = os.environ.get("AEGIS_TELEGRAM_ENABLED_DEFAULT", "").strip().lower()
    return raw in ("1", "true", "yes", "on")


_TELEGRAM_ENABLED: bool = _default_telegram_enabled()


def is_telegram_enabled() -> bool:
    return bool(TELEGRAM is not None and _TELEGRAM_ENABLED)


def _telegram_unlock_code() -> str:
    return os.environ.get("AEGIS_TELEGRAM_UNLOCK_CODE", "").strip()


def _telegram_status(reachable: bool = False) -> dict[str, Any]:
    return {
        "configured": bool(_TG_TOKEN and _TG_CHAT and TELEGRAM is not None),
        "reachable": reachable,
        "enabled": is_telegram_enabled(),
        "unlock_required": bool(_telegram_unlock_code()),
        "polling": bool(TELEGRAM is not None and getattr(TELEGRAM, "_polling", False)),
    }


# ----------------------------------------------------------------------
# Global exception handler: never return a bare 500 / stack trace to the UI.
# CORS middleware still adds its headers to these responses.
# ----------------------------------------------------------------------
@app.exception_handler(Exception)
async def _unhandled_exception_handler(request: Request, exc: Exception):
    if isinstance(exc, HTTPException):
        raise exc
    log.exception("Unhandled exception on %s %s: %s", request.method, request.url.path, exc)
    return JSONResponse(
        status_code=500,
        content={"detail": "internal server error"},
    )


def get_clock(session_id: str = "default") -> SessionClock:
    """Get or create a SessionClock for the given session_id."""
    if session_id not in CLOCKS:
        base_params = SCENARIOS["baseline"]["parameters"]
        CLOCKS[session_id] = SessionClock(
            session_id,
            "baseline",
            base_params,
            telegram=TELEGRAM,
            telegram_enabled=is_telegram_enabled,
        )
    return CLOCKS[session_id]


# Initialize default session clock at import time
get_clock("default")


def _strip_llm_timing(ev: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(ev, dict):
        return ev
    ex = ev.get("exchange")
    clean_ex = {k: v for k, v in ex.items() if k != "latency_ms"} if isinstance(ex, dict) else ex
    return {**ev, "exchange": clean_ex}


def _plan_hash_input(result: dict, trace: list) -> dict:
    """Build the hash input for a plan result.

    Excludes compute_ms, trace elapsed_ms, and llm_evidence.exchange.latency_ms
    (real timings) so the hash stays deterministic across replays and recompute calls.
    """
    # Strip elapsed_ms from trace entries — real timings never enter the hash.
    clean_trace = []
    for step in trace:
        clean = {k: v for k, v in step.items() if k != "elapsed_ms"}
        clean_trace.append(clean)

    return {
        "scenario_id": result["scenario_id"],
        "total_candidates_evaluated": result["total_candidates_evaluated"],
        "selected_action_id": result["selected_action_id"],
        "requires_manager_approval": result["requires_manager_approval"],
        "explanation": result["explanation"],
        "tiles": result["tiles"],
        "llm_evidence": _strip_llm_timing(result.get("llm_evidence")),
        "trace": clean_trace,
    }


# ----------------------------------------------------------------------
# Session-scoped engine (delegates to the session clock)
# ----------------------------------------------------------------------
def _default_engine() -> Engine:
    """Get the default session's engine, initialized from baseline scenario."""
    return get_clock("default").eng


# Initialize default session engine at import time
_default_engine()


@app.get("/health")
def health():
    """Health check: returns version + contract version."""
    return {"ok": True, "version": "2.5.0", "contract_version": _CONTRACT["meta"]["version"], "mode": "live"}


@app.get("/health/integrations")
async def health_integrations():
    """Integration health: LLM provider + Telegram status, no secrets exposed."""
    llm_status = get_llm_status()

    tg_configured = bool(_TG_TOKEN and _TG_CHAT and TELEGRAM is not None)
    tg_reachable = False
    if tg_configured and TELEGRAM is not None:
        try:
            tg_reachable = await TELEGRAM.check_reachable()
        except Exception:
            tg_reachable = False

    return {
        "llm": llm_status,
        "telegram": _telegram_status(reachable=tg_reachable),
    }


@app.get("/integrations/telegram")
async def get_telegram_integration():
    """Return global Telegram switch & readiness status (never returns unlock code or token)."""
    tg_reachable = False
    if TELEGRAM is not None:
        try:
            tg_reachable = await TELEGRAM.check_reachable()
        except Exception:
            tg_reachable = False
    return {"ok": True, "telegram": _telegram_status(reachable=tg_reachable)}


@app.post("/integrations/telegram")
async def set_telegram_integration(req: TelegramConfigRequest):
    """Toggle global Telegram alerts ON or OFF (turning ON may require AEGIS_TELEGRAM_UNLOCK_CODE)."""
    global _TELEGRAM_ENABLED
    if not req.enabled:
        _TELEGRAM_ENABLED = False
        if TELEGRAM is not None:
            await TELEGRAM.stop_polling()
        log.info("TELEGRAM_SWITCH enabled=false")
        return {"ok": True, "telegram": _telegram_status(reachable=False)}

    if TELEGRAM is None:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "TELEGRAM_NOT_CONFIGURED",
                "reason": "Telegram bot token or chat ID is not configured on the server.",
            },
        )

    expected = _telegram_unlock_code()
    if expected:
        provided = (req.unlock_code or "").strip()
        if not hmac.compare_digest(provided, expected):
            raise HTTPException(
                status_code=403,
                detail={
                    "code": "INVALID_UNLOCK_CODE",
                    "reason": "Invalid or missing unlock code for Telegram notifications.",
                },
            )

    _TELEGRAM_ENABLED = True
    await TELEGRAM.start_polling()
    tg_reachable = False
    try:
        tg_reachable = await TELEGRAM.check_reachable()
    except Exception:
        tg_reachable = False
    log.info("TELEGRAM_SWITCH enabled=true polling=%s reachable=%s", TELEGRAM._polling, tg_reachable)
    return {"ok": True, "telegram": _telegram_status(reachable=tg_reachable)}


@app.get("/llm/models")
async def llm_models():
    """List supported AI models (queries live Groq /models if key is configured)."""
    status = get_llm_status()
    groq_key = _resolve_api_key("groq")
    source = "catalog"
    models = list(GROQ_MODELS)
    if groq_key:
        provider = GroqProvider(
            model=status.get("model"),
            api_key=groq_key,
            base_url=os.environ.get("AEGIS_GROQ_BASE_URL"),
        )
        try:
            live_models = await provider.list_models(timeout_s=4.0)
            if live_models:
                models = live_models
                source = "groq_api"
        except LLMUnavailable:
            pass

    return {
        "provider": status["provider"],
        "active_model": status.get("model"),
        "ok": status["ok"],
        "key_configured": status["key_configured"],
        "source": source,
        "models": models,
    }


@app.post("/llm/config")
async def llm_config(req: LLMConfigRequest):
    """Switch active LLM provider / Groq AI model (or set session API key).

    Never echoes API keys in responses. Invalid provider names return HTTP 422.
    """
    try:
        status = configure_llm(provider=req.provider, model=req.model, api_key=req.api_key)
    except ValueError as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": "REFUSED_OUT_OF_SCOPE", "reason": str(exc)},
        )
    return {"ok": True, "llm": status}


# ----------------------------------------------------------------------
# Telegram background long-polling (starts with the app, never blocks WS)
# ----------------------------------------------------------------------
@app.on_event("startup")
async def _startup_telegram():
    """Start Telegram long-polling only if enabled by default, and warm planner threadpool."""
    if TELEGRAM is not None:
        if is_telegram_enabled():
            await TELEGRAM.start_polling()
        asyncio.create_task(TELEGRAM.check_reachable())
    try:
        clk = get_clock("default")
        loop = asyncio.get_event_loop()
        loop.run_in_executor(
            None,
            functools.partial(
                build_tiles,
                clk.snapshot(),
                AUTONOMOUS_SEED,
                20,
                True,
                include_llm_candidates=False,
            ),
        )
    except Exception:
        pass


@app.on_event("shutdown")
async def _shutdown_telegram():
    """Stop Telegram polling on shutdown."""
    if TELEGRAM is not None:
        await TELEGRAM.stop_polling()


@app.get("/state", response_model=StateResponse)
def get_state(x_session_id: str = Header(default="default")):
    """Current microgrid state.

    Never crashes the UI: if Pydantic validation ever fails, serve the last
    good state with a `degraded: true` flag and log loudly instead of a bare 500.
    """
    clock = get_clock(x_session_id)
    snapshot = clock.snapshot()
    try:
        validated = StateResponse.model_validate(snapshot)
        _LAST_GOOD_STATE[x_session_id] = snapshot
        return validated.model_dump(mode="json")
    except ValidationError as exc:
        log.exception(
            "/state validation failed for session %s: %s", x_session_id, exc
        )
        last_good = _LAST_GOOD_STATE.get(x_session_id, snapshot)
        payload = dict(last_good)
        payload["degraded"] = True
        return JSONResponse(status_code=200, content=payload)


@app.post("/reset")
def reset(
    scenario_id: str = "baseline",
    start_hour: float | None = None,
    seed: int = 42,
    x_session_id: str = Header(default="default"),
):
    """Reset session engine to a fresh scenario block.

    Accepts optional start_hour (e.g. 10.0 for daytime demo) and fixed seed.
    """
    if scenario_id not in SCENARIOS:
        raise HTTPException(status_code=404, detail=f"Unknown scenario: {scenario_id}")
    params = dict(SCENARIOS[scenario_id]["parameters"])
    if start_hour is not None:
        params["start_hour"] = float(start_hour)
    clock = get_clock(x_session_id)
    clock.reset(scenario_id, params, seed=seed)
    state = clock.snapshot()
    state["active_replay_id"] = None
    return StateResponse.model_validate(state).model_dump(mode="json")


@app.post("/plan")
async def plan(horizon_min: int = 15, max_candidates: int = DEFAULT_CANDIDATES,
               x_session_id: str = Header(default="default")):
    """Real POST /plan: grid-search planner returning 8 tiles with trace.

    Runs in a thread executor so the WebSocket state_tick (1 Hz) never stalls.
    """
    clock = get_clock(x_session_id)
    return await clock.plan_in_executor(horizon_min, max_candidates)


@app.post("/validate")
def validate(body: ValidateRequest, x_session_id: str = Header(default="default")):
    """Guardrail verdict for a single action (wired for UI use).

    Returns action-in guardrail verdict, veto codes, and predicted
    nominal + worst-case results (including worst-case peak hotspot).
    """
    action = body.action
    clock = get_clock(x_session_id)
    state = clock.planning_state()
    import_limit_kw = state.get("import_limit_kw", 1000.0)

    # Run nominal and worst-case simulations for the guardrail
    from app.planner import simulate
    nominal_traj = simulate(state, action, 15, worst=False)
    worst_traj = simulate(state, action, 15, worst=True)

    bounds_v, traj_v = evaluate(
        action, worst_traj, state,
        import_limit_kw=import_limit_kw,
        bess_soc=state.get("bess_soc", 0.5),
        final_state=worst_traj[-1] if worst_traj else state,
    )

    nominal_result = {
        "peak_hotspot_c": max(s.get("hotspot_c", 0) for s in nominal_traj),
        "max_line_b_pu": max(s.get("line_b_pu", 0) for s in nominal_traj),
        "max_line_c_pu": max(s.get("line_c_pu", 0) for s in nominal_traj),
        "min_voltage_pu": min(s.get("bus_voltage_pu", 1.0) for s in nominal_traj),
        "min_tank_m": min(s.get("tank_m", 0) for s in nominal_traj),
        "energy_not_served_kwh": 0.0,
    }

    worst_case_result = {
        "peak_hotspot_c": max(s.get("hotspot_c", 0) for s in worst_traj),
        "max_line_b_pu": max(s.get("line_b_pu", 0) for s in worst_traj),
        "max_line_c_pu": max(s.get("line_c_pu", 0) for s in worst_traj),
        "min_voltage_pu": min(s.get("bus_voltage_pu", 1.0) for s in worst_traj),
        "min_tank_m": min(s.get("tank_m", 0) for s in worst_traj),
        "energy_not_served_kwh": 0.0,
    }

    veto_codes: list[str] = []
    if not bounds_v.approved:
        return {
            "verdict": "refused",
            "veto_reason": bounds_v.code,
            "veto_codes": [bounds_v.code] if bounds_v.code else [],
            "nominal_result": None,
            "worst_case_result": None,
        }

    if not traj_v.approved:
        veto_codes = [traj_v.code] if traj_v.code else []
        return {
            "verdict": "vetoed",
            "veto_reason": traj_v.code,
            "veto_codes": veto_codes,
            "nominal_result": nominal_result,
            "worst_case_result": worst_case_result,
        }

    return {
        "verdict": "approved",
        "veto_reason": None,
        "veto_codes": [],
        "nominal_result": nominal_result,
        "worst_case_result": worst_case_result,
    }


@app.post("/event")
async def event(req: EventRequest, x_session_id: str = Header(default="default")):
    """POST /event — parse a free-text or chip event and (optionally) apply it.

    Two-stage parser: optional LLM (AEGIS_LLM_PROVIDER, default "none") with a
    4 s time limit and graceful fallback; deterministic keyword fast path always
    available and fully offline.

    If confirmed=False the deltas are NOT applied; the response carries the
    parsed event + proposed deltas so the frontend can show a preview dialog
    with an 8-tile plan. No Telegram is sent at this stage.

    If confirmed=True the deltas are applied to the live session engine and a
    single manager-approval record is created with briefing_id, status=pending,
    expires_at (90 s). A Telegram briefing is sent for that record. Returns
    briefing_id and expires_at so the frontend can show a pending countdown.

    Unmodeled requests return HTTP 422 with a clear reason and the closest
    supported alternative — never silently ignored.
    """
    clock = get_clock(x_session_id)
    result = handle_event(
        text=req.text,
        event_id=req.event_id,
        confirmed=req.confirmed,
        eng=clock.eng,
    )

    if result.get("refusal"):
        raise HTTPException(status_code=422, detail={
            "verdict": result["refusal_code"],
            "reason": result["message"],
            "closest_supported": result["closest_supported"],
        })

    # Not confirmed: return the parse + proposed deltas only. No plan, no
    # Telegram — the frontend shows a preview dialog with an 8-tile plan
    # derived from the proposed deltas and asks the user to confirm.
    if not req.confirmed:
        return {
            "parsed_event_id": result["parsed_event_id"],
            "modeled": result.get("modeled", False),
            "requires_confirmation": result.get("requires_confirmation", True),
            "proposed_deltas": result.get("proposed_deltas"),
            "message": result.get("message", ""),
            "llm_used": result.get("llm_used", False),
            "parser": result.get("parser", "fast_path"),
            "requires_manager_approval": False,
        }

    # Confirmed: deltas already applied by handle_event. Run the SAME 8-stage
    # pipeline as the autonomous loop: emit ordered stage messages -> register
    # replay -> open approval record -> send Telegram briefing AFTER stages.
    live_state = clock.planning_state()
    log.info(
        "EVENT_CONFIRM text=%r parsed_event_id=%s outage=%s telegram=%s speed=%s running=%s",
        req.text, result.get("parsed_event_id"), live_state.get("outage_active"),
        clock.telegram is not None, clock.speed, clock.running,
    )

    try:
        plan_response, b = await clock.run_pipeline_and_brief(
            trigger={
                "kind": "event",
                "event_id": result.get("parsed_event_id"),
                "text": result.get("message", "") or req.text,
                "source": "manual_event",
                "t_sim_min": live_state.get("timestamp_sim_min", 0),
            },
            source="manual_event",
            deadline_real_s=90.0,
            defer_telegram=req.defer_telegram,
        )
        log.info(
            "EVENT_CONFIRM_COMPLETE bid=%s plan_id=%s selected=%s telegram_ok=%s",
            b.get("briefing_id"), plan_response.get("replay_id"),
            plan_response.get("selected_action_id"), b.get("telegram_ok"),
        )
    except Exception as exc:
        log.exception("EVENT: pipeline/briefing FAILED: %r", exc)
        raise HTTPException(status_code=500, detail="briefing failed")

    return {
        "event_id": result["parsed_event_id"],
        "parsed_event_id": result["parsed_event_id"],
        "modeled": result.get("modeled"),
        "requires_confirmation": result.get("requires_confirmation"),
        "proposed_deltas": result.get("proposed_deltas"),
        "message": result.get("message"),
        "llm_used": result.get("llm_used", False),
        "parser": result.get("parser", "fast_path"),
        "requires_manager_approval": b["approval"]["required"],
        "briefing_id": b["briefing_id"],
        "plan_id": plan_response["replay_id"],
        "backup_plan_id": b["approval"]["fallback"].get("action_id"),
        "expires_at": b["approval"].get("expires_at"),
        "deadline_real_s": b["approval"].get("deadline_real_s"),
        "plan": plan_response,
        "briefing": b,
        "telegram_ok": b.get("telegram_ok", False),
        "telegram_deferred": bool(b.get("telegram_deferred", False)),
        "telegram_warning": b.get("telegram_warning"),
    }


@app.get("/approvals/active")
async def active_approval(x_session_id: str = Header(default="default")):
    """Return the active pending approval + latest briefing + latest plan (for WS reconnect)."""
    clock = get_clock(x_session_id)
    pending = clock._approvals.latest_pending()
    if pending is None:
        return {
            "approval": None,
            "briefing": clock._latest_briefing,
            "plan": clock._latest_plan_response,
            "sim_speed": clock.speed,
            "sim_running": clock.running,
        }
    return {
        "approval": clock._approvals.get_state(pending.briefing_id),
        "briefing": clock._briefings_by_id.get(pending.briefing_id) or clock._latest_briefing,
        "plan": clock._latest_plan_response,
        "sim_speed": clock.speed,
        "sim_running": clock.running,
    }


@app.get("/approvals/{briefing_id}")
async def approval_state(briefing_id: str, x_session_id: str = Header(default="default")):
    """GET /approvals/{briefing_id} — return current approval state for polling."""
    clock = get_clock(x_session_id)
    state = clock._approvals.get_state(briefing_id)
    if state is None:
        raise HTTPException(status_code=404, detail="briefing not found")
    return {
        **state,
        "briefing": clock._briefings_by_id.get(briefing_id),
        "plan": clock._latest_plan_response if (
            clock._latest_plan_response and clock._latest_plan_response.get("replay_id") == state.get("plan_id")
        ) else None,
    }


@app.post("/approvals/{briefing_id}/dispatch_telegram")
async def dispatch_approval_telegram(briefing_id: str, x_session_id: str = Header(default="default")):
    """Send deferred Telegram briefing AFTER the 8 pipeline stages finish in UI, then start the 90s timer."""
    clock = get_clock(x_session_id)
    a = clock._approvals.get(briefing_id)
    b = clock._briefings_by_id.get(briefing_id)
    if a is None or b is None:
        raise HTTPException(status_code=404, detail="briefing not found")
    need = bool(b.get("approval", {}).get("required", True))
    res = await dispatch_briefing_telegram(
        a,
        b,
        approvals=clock._approvals,
        telegram=clock.effective_telegram,
        push=clock._push_agent_msg,
        source_name=a.source or "manual_event",
        need=need,
        plan_id=a.plan_id,
        on_telegram_done=clock._broadcast_approval_update,
    )
    return {
        **res,
        "briefing_id": briefing_id,
        "approval": clock._approvals.get_state(briefing_id),
    }


@app.post("/approvals/{briefing_id}/resend_telegram")
async def resend_approval_telegram(briefing_id: str, x_session_id: str = Header(default="default")):
    """Retry sending a briefing notification to Telegram if an earlier send failed."""
    clock = get_clock(x_session_id)
    a = clock._approvals.get(briefing_id)
    b = clock._briefings_by_id.get(briefing_id)
    if a is None or b is None:
        raise HTTPException(status_code=404, detail="briefing not found")
    tg = clock.effective_telegram
    if clock.telegram is not None and tg is None:
        return {"ok": False, "warning": "Telegram alerts are currently OFF — turn Telegram ON first"}
    if tg is None:
        return {"ok": False, "warning": "Telegram not configured"}
    try:
        res = await tg.send_briefing(
            render_telegram(b), briefing_id, a.status == "pending", source="manual_resend",
        )
        ok = bool(isinstance(res, dict) and res.get("ok"))
        log.info("TELEGRAM_RESEND briefing_id=%s response=%s", briefing_id, res)
        if ok and res.get("result"):
            msg_id = res["result"]["message_id"]
            a.telegram_message_id = msg_id
            a.telegram_warning = None
            b["telegram_message_id"] = msg_id
            b["telegram_ok"] = True
            b["telegram_warning"] = None
            await clock._broadcast_approval_update(briefing_id)
            return {"ok": True, "telegram_message_id": msg_id}
        warn = f"Telegram resend failed (response={res})"
        a.telegram_warning = warn
        await clock._broadcast_approval_update(briefing_id)
        return {"ok": False, "warning": warn}
    except Exception as exc:
        warn = f"Telegram resend error: {exc}"
        a.telegram_warning = warn
        await clock._broadcast_approval_update(briefing_id)
        return {"ok": False, "warning": warn}
    return state


@app.post("/scenarios/generate")
def scenarios_generate(req: ScenarioGenerateRequest):
    """POST /scenarios/generate — boundary-seeking compound scenarios.

    Generates `count` compound scenarios (seeded, deterministic), runs each
    through the same engine + guardrail + planner as /plan, and returns the
    scenario, the best plan, and why.  Total runtime limited to ~3 s.
    """
    result = generate(
        count=req.count,
        boundary_bias=req.boundary_bias,
        seed=req.seed,
    )
    return result


@app.post("/benchmark")
def benchmark(req: BenchmarkRequest):
    """POST /benchmark — run the 5 canonical scenarios + 3 trap cases.

    Returns {passed, total, unsafe_commands_executed, mean_decision_ms, results}.
    Expected: passed=8, total=8.  Trap cases prove the guardrail works; a trap
    passes only when it is correctly vetoed/refused.
    """
    return run_benchmark(suite=req.suite)


@app.post("/simulate")
def simulate_endpoint(req: SimulateRequest, x_session_id: str = Header(default="default")):
    """Simulate an action or scenario on a COPY of the state (never mutates live engine).

    Returns nominal and worst-case per-minute trajectories of hotspot, tank,
    BESS SoC, line loading, and curtailment, plus guardrail verdict & breach minute.
    """
    from app.planner import simulate

    clock = get_clock(x_session_id)
    if req.scenario_id is not None:
        if req.scenario_id not in SCENARIOS:
            raise HTTPException(status_code=404, detail=f"Unknown scenario: {req.scenario_id}")
        sim_eng = Engine(req.scenario_id, dict(SCENARIOS[req.scenario_id]["parameters"]))
        base_state = sim_eng.snapshot()
    else:
        base_state = clock.planning_state()

    outage_active = bool(base_state.get("outage_active", False))
    action = dict(req.action) if req.action is not None else {
        "bess_kw": 0.0,
        "ev_throttle_pct": 0.0,
        "cold_storage_curtailed": False,
        "pump_pct": 0.0 if outage_active else 1.0,
        "homes_curtail_pct": 0.0,
        "school_curtail_pct": 0.0,
        "reroute_to_line_c": bool(base_state.get("line_b_fault", False)),
    }

    horizon = max(1, min(60, int(req.horizon_min)))
    nominal_traj = simulate(base_state, action, horizon, worst=False)
    worst_traj = simulate(base_state, action, horizon, worst=True)

    import_limit_kw = float(base_state.get("import_limit_kw", 1000.0))
    bounds_v, traj_v = evaluate(
        action,
        worst_traj,
        base_state,
        import_limit_kw=import_limit_kw,
        bess_soc=base_state.get("bess_soc", 0.5),
        final_state=worst_traj[-1] if worst_traj else base_state,
    )

    def _to_points(traj: list[dict[str, Any]]) -> list[dict[str, Any]]:
        pts = []
        for idx, s in enumerate(traj, 1):
            pts.append({
                "t_min": s.get("timestamp_sim_min", idx),
                "hotspot_c": s["hotspot_c"],
                "tank_m": s["tank_m"],
                "bess_soc": s["bess_soc"],
                "line_b_pu": s["line_b_pu"],
                "line_c_pu": s["line_c_pu"],
                "load_pu": s["load_pu"],
                "ev_throttle_pct": s["ev_throttle_pct"],
                "homes_curtail_pct": s["homes_curtail_pct"],
                "school_curtail_pct": s["school_curtail_pct"],
                "cold_storage_curtailed": s["cold_storage_curtailed"],
                "state": s,
            })
        return pts

    veto_code = None
    veto_reason = None
    verdict = "approved"
    if not bounds_v.approved:
        verdict = "vetoed"
        veto_code = bounds_v.code
        veto_reason = bounds_v.reason
    elif traj_v is not None and not traj_v.approved:
        verdict = "vetoed"
        veto_code = traj_v.code
        veto_reason = traj_v.reason

    breach_t_min = None
    for idx, s in enumerate(worst_traj, 1):
        if (
            s["hotspot_c"] > 105.0
            or s["line_b_pu"] > 1.0
            or s["line_c_pu"] > 1.0
            or s["tank_m"] < 2.4
            or s["import_kw"] > import_limit_kw
        ):
            breach_t_min = s.get("timestamp_sim_min", idx)
            break

    return {
        "scenario_id": base_state.get("scenario_id", "baseline"),
        "verdict": verdict,
        "veto_code": veto_code,
        "veto_reason": veto_reason,
        "breach_t_min": breach_t_min,
        "nominal_trajectory": _to_points(nominal_traj),
        "worst_case_trajectory": _to_points(worst_traj),
    }


@app.post("/apply")
async def apply(req: ApplyRequest, x_session_id: str = Header(default="default")):
    """Re-validate and apply a planned action to the live grid.

    Returns 409 STALE_PLAN (with fresh_plan) if an approved plan became invalid
    because the live grid state moved since /plan.
    Returns 422 {code, reason, veto_codes} if the action itself is vetoed or
    missing required manager approval.
    """
    record = get_replay(req.replay_id)
    if record is None:
        raise HTTPException(status_code=404, detail=f"Unknown replay_id: {req.replay_id}")

    candidates = record.get("candidates", {})
    if req.action_id not in candidates:
        raise HTTPException(status_code=404, detail=f"Unknown action_id: {req.action_id}")
    action = candidates[req.action_id]
    planned_tile = next(
        (t for t in record.get("tiles", []) if t.get("action_id") == req.action_id),
        None,
    )
    was_approved_at_plan = planned_tile is not None and planned_tile.get("verdict") == "approved"

    clock = get_clock(x_session_id)
    live_state = clock.planning_state()
    import_limit_kw = live_state.get("import_limit_kw", 1000.0)

    plan_state = record.get("state", {})
    state_moved = (
        plan_state.get("timestamp_sim_min") != live_state.get("timestamp_sim_min")
        or plan_state.get("scenario_id") != live_state.get("scenario_id")
        or plan_state.get("outage_active") != live_state.get("outage_active")
        or plan_state.get("line_b_fault") != live_state.get("line_b_fault")
        or abs(float(plan_state.get("hotspot_c", 0.0)) - float(live_state.get("hotspot_c", 0.0))) > 0.25
    )

    from app.planner import simulate
    worst_traj = simulate(live_state, action, 15, worst=True)
    bounds_v, traj_v = evaluate(
        action,
        worst_traj,
        live_state,
        import_limit_kw=import_limit_kw,
        bess_soc=live_state.get("bess_soc", 0.5),
        final_state=worst_traj[-1] if worst_traj else live_state,
    )

    fail_code = None
    fail_reason = None
    if not bounds_v.approved:
        fail_code = bounds_v.code
        fail_reason = bounds_v.reason
    elif traj_v is not None and not traj_v.approved:
        fail_code = traj_v.code
        fail_reason = traj_v.reason

    if fail_code is not None:
        if was_approved_at_plan and state_moved:
            fresh_plan = await clock.plan_in_executor(15, DEFAULT_CANDIDATES)
            return JSONResponse(
                status_code=409,
                content={
                    "code": "STALE_PLAN",
                    "reason": (
                        f"Grid state changed since /plan (plan t={plan_state.get('timestamp_sim_min')}m, "
                        f"live t={live_state.get('timestamp_sim_min')}m): {fail_reason}"
                    ),
                    "veto_codes": [fail_code],
                    "fresh_plan": fresh_plan,
                },
            )
        return JSONResponse(
            status_code=422,
            content={
                "code": fail_code,
                "reason": fail_reason,
                "veto_codes": [fail_code],
            },
        )

    # Manager approval check
    needs_approval = gr_requires_approval(action, live_state.get("outage_active", False))
    if needs_approval and not req.manager_approved:
        return JSONResponse(
            status_code=422,
            content={
                "code": "MANAGER_APPROVAL_REQUIRED",
                "reason": f"Action {req.action_id} requires manager approval",
                "veto_codes": ["MANAGER_APPROVAL_REQUIRED"],
            },
        )

    # Apply the action to the live engine and resume clock
    clock.eng.apply_action(action)
    clock.eng.step(1.0)
    clock.resume_after_decision()
    await clock.push_tick(advance=False)
    new_state = clock.eng.snapshot()

    return {
        "applied": True,
        "action_id": req.action_id,
        "replay_id": req.replay_id,
        "state": new_state,
    }


@app.post("/approvals/{briefing_id}/respond")
async def respond_approval(
    briefing_id: str,
    body: ApprovalRespondRequest,
    x_session_id: str = Header(default="default"),
):
    """Approve or reject an active briefing via single unified resolve_approval()."""
    clock = get_clock(x_session_id)
    res = await clock._approvals.resolve_approval(
        briefing_id, body.approved, body.responded_by, source="dashboard",
    )
    if res.get("already_resolved"):
        return {
            "status": "ignored",
            "already_resolved": True,
            "current_status": res.get("current_status"),
            "briefing_id": briefing_id,
            "approval": clock._approvals.get_state(briefing_id),
            "state": clock.snapshot(),
        }

    if res.get("status") == "rejected_rebrief":
        if clock._approvals.latest_pending() is None:
            clock.resume_after_decision()
    else:
        clock.resume_after_decision()

    await clock.push_tick(advance=False)
    approval_obj = clock._approvals.get(briefing_id)
    new_bid = approval_obj.rebrief_briefing_id if approval_obj else None
    return {
        "status": res["status"],
        "already_resolved": False,
        "briefing_id": briefing_id,
        "plan_id": res.get("plan_id"),
        "executed_action_id": res.get("executed_action_id"),
        "rebrief_briefing_id": new_bid,
        "approval": clock._approvals.get_state(briefing_id),
        "rebrief_approval": clock._approvals.get_state(new_bid) if new_bid else None,
        "rebrief_briefing": clock._briefings_by_id.get(new_bid) if new_bid else None,
        "state": clock.snapshot(),
    }


@app.post("/clock/resume")
async def resume_clock_endpoint(x_session_id: str = Header(default="default")):
    """Resume the session simulation clock if frozen awaiting a decision."""
    clock = get_clock(x_session_id)
    clock.resume_after_decision()
    clock.set_running(True)
    await clock.push_tick(advance=False)
    return {"sim_running": clock.running, "state": clock.snapshot()}


@app.get("/replay/{replay_id}")
def replay(replay_id: str, recompute: bool = False):
    """Return the stored trace and tiles (never recomputed) and verify hash.

    The hash is computed at /plan time and stored with the replay record.
    With ?recompute=true, the planner is re-run from the stored state + seed
    and the recomputed hash is compared with the stored one.
    """
    record = get_replay(replay_id)
    if record is None:
        raise HTTPException(status_code=404, detail=f"Unknown replay_id: {replay_id}")

    stored_hash = record.get("stored_hash")

    # If recompute is requested, re-run the planner from stored state + seed
    # (reusing stored LLM candidates without calling the LLM again).
    if recompute:
        from app.planner import build_tiles
        eng_state = record["state"]
        seed = record.get("seed", 42)
        max_candidates = record.get("request", {}).get("max_candidates", DEFAULT_CANDIDATES)
        recompute_result = build_tiles(
            eng_state,
            seed=seed,
            max_candidates=max_candidates,
            return_trace=True,
            include_llm_candidates=False,
            stored_llm_result=record.get("llm_replay_input"),
        )
        recompute_trace = recompute_result.pop("trace")
        recompute_hash_input = _plan_hash_input(recompute_result, recompute_trace)
        recomputed_hash = sha256_hex(recompute_hash_input)
        match = (recomputed_hash == stored_hash)
        return {
            "replay_id": replay_id,
            "match": match,
            "recomputed_hash": recomputed_hash,
            "stored_hash": stored_hash,
        }

    # Use the stored trace and tiles directly (never recomputed).
    stored_tiles = record["tiles"]
    stored_trace = record.get("trace", [])

    # Build the plan_response from stored data (excluding compute_ms which varies)
    plan_response = {
        "replay_id": record.get("replay_id", replay_id),
        "scenario_id": record["scenario_id"],
        "total_candidates_evaluated": record.get(
            "total_candidates_evaluated",
            len([t for t in stored_tiles if t["action_id"] != "LIVE"]),
        ),
        "compute_ms": 0.0,
        "selected_action_id": record.get("selected_action_id"),
        "selected_tile": stored_tiles[7] if len(stored_tiles) >= 8 else stored_tiles[-1] if stored_tiles else None,
        "requires_manager_approval": record.get("requires_manager_approval", False),
        "explanation": record.get("explanation", ""),
        "tiles": stored_tiles,
        "llm_evidence": record.get("llm_evidence"),
        "trace": stored_trace,
    }

    # Hash the plan_response excluding elapsed_ms and compute_ms (real timings).
    hash_input = _plan_hash_input(plan_response, stored_trace)
    current_hash = sha256_hex(hash_input)

    # stored_hash is now always set at /plan time (no lazy storage).
    match = (current_hash == stored_hash) if stored_hash is not None else False

    return {
        "replay_id": replay_id,
        "match": match,
        "hash": current_hash,
        "stored_hash": stored_hash,
        "plan_response": plan_response,
    }


@app.websocket("/ws")
async def ws(sock: WebSocket, x_session_id: str = Header(default="default")):
    """WebSocket: pushes state_tick at 1 Hz from a per-session SessionClock.

    Only ONE clock loop task runs per session regardless of subscriber count,
    and it stops automatically when the last client disconnects.
    """
    await sock.accept()
    clock = get_clock(x_session_id)

    async def push(msg: dict) -> None:
        await sock.send_json(msg)

    async def reader():
        while True:
            try:
                msg = await sock.receive_json()
            except Exception:
                return
            if msg.get("type") == "clock_control":
                if msg.get("action") == "set_speed":
                    clock.set_speed(float(msg["sim_speed"]))
                if msg.get("action") in ("pause", "resume"):
                    clock.set_running(msg["action"] == "resume")
                await clock.push_tick(advance=False)

    await clock.add_subscriber(push)
    try:
        await reader()
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        clock.remove_subscriber(push)
