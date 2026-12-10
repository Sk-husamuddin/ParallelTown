# Phase 7.5: Manager briefing, Telegram approval and no-reply fallback

Contract: v2.3.0 (`ManagerBriefing`, `AgentMessage`, `constants.approval`, `constants.veto_codes`).
Code: `backend_phase_7_5/` (15 tests passing standalone, using a fake Telegram server).

## What the manager gets
When the autonomous loop (or `/event`) triggers the planner, the agent builds one **briefing**:

1. **Problem**: what happens if nothing is done (hot-spot, line, tank or supply breach, minutes to breach).
2. **Options weighed**: every candidate with its guardrail verdict and veto code.
3. **Decision and why**: the numbers behind the choice, and a reason for every rejected option.
4. **Steps**: the ordered actions the agent will run (battery, EV, cold storage, pump, Tier 2 if needed, hospital stays protected).
5. **Approval**: required or not, deadline, channels, and the fallback plan.

The briefing appears in the dashboard (`AgentMessage` with `kind: "briefing"` on the WebSocket) and in Telegram with **Approve** and **Reject** buttons.

## Decision flow
```
planner result
   |-- selected plan needs no approval ---------> apply now, send the briefing as an FYI
   |-- selected plan needs approval (Tier 2 or outage)
          open approval (deadline 90 s) + send briefing
          |-- Approve ----------> run the selected plan
          |-- Reject -----------> run the fallback plan
          |-- no reply by deadline -> agent runs the fallback plan, tells the manager
```
**Fallback plan** = the best guardrail-approved plan that needs no approval. If none exists and the grid is islanded or a breach is predicted within 15 minutes, the best approved plan runs as an **emergency override**. If nothing passes the guardrail, the agent holds the state and repeats the escalation. Tier 1 (hospital, telecom) is never curtailed. Every execution re-runs the guardrail on the live state first.

## Files
| File | Role |
|---|---|
| `app/agents/briefing.py` | builds the briefing, steps, reasons, fallback, Telegram text |
| `app/agents/manager_flow.py` | glue: open approval, publish, notify, auto-apply routine plans |
| `app/approvals/service.py` | pending approvals, timer, first answer wins |
| `app/notify/telegram.py` | send, long-poll, authorised callbacks, offline backoff |
| `tests/plan_fixtures.py`, `tests/test_manager_flow.py` | synthetic plans and 15 tests |

`briefing.py` has its own `requires_approval`. Replace it with an import of the single rule in your guardrail so the rule lives in one place.

## Telegram setup (10 min)
1. In Telegram open **@BotFather**, send `/newbot`, copy the token.
2. Send any message to your new bot, then open `https://api.telegram.org/bot<TOKEN>/getUpdates` in a browser and copy `chat.id`.
3. Set the variables (never commit them; `.env` is already in `.gitignore`):
```bat
set TELEGRAM_BOT_TOKEN=123456:ABC...
set TELEGRAM_CHAT_ID=987654321
```
4. If either variable is missing, Telegram is simply off and the dashboard path still works.

## Wiring in `app/main.py`
```python
import os, asyncio
from contextlib import asynccontextmanager
from app.notify.telegram import TelegramClient
from app.approvals.service import ApprovalService

def make_telegram():
    tok, chat = os.getenv("TELEGRAM_BOT_TOKEN"), os.getenv("TELEGRAM_CHAT_ID")
    return TelegramClient(tok, chat) if tok and chat else None

@asynccontextmanager
async def lifespan(app):
    app.state.telegram = make_telegram()
    async def execute(action_id, reason):
        ...  # 1) re-run the guardrail on the LIVE state  2) apply  3) record `reason` in the replay log  4) push an AgentMessage
    app.state.approvals = ApprovalService(execute, on_change=None)
    task = asyncio.create_task(app.state.telegram.poll_forever(app.state.approvals.respond)) if app.state.telegram else None
    yield
    if task: task.cancel()

app = FastAPI(title="AegisGrid Twin API", version="2.3.0", lifespan=lifespan)
```
Call `raise_briefing(plan, approvals=..., telegram=..., push=..., execute=..., trigger=..., minutes_to_breach=..., outage_active=...)` from the autonomous loop and from `/event` when `confirmed` is true. In `POST /apply`, if `approvals.pending_for_action(action_id)` exists, call `approvals.respond(briefing_id, manager_approved, "dashboard")` instead of applying directly.

## Rules that keep it safe
- Only `TELEGRAM_CHAT_ID` (or ids you list in `manager_ids`) may decide. Anyone else gets "Not authorised".
- The first answer wins. A late tap after the timeout is ignored, so an action never runs twice.
- Telegram failures never raise into the simulation loop (2 s send timeout, 3 s backoff when offline).
- **Replay determinism:** the real-time wait is not replayable. Record the outcome (`approved`, `rejected`, `timeout`) and the sim minute it happened as an input in the replay log, and never re-wait during replay.
- For the demo, set `deadline_real_s` to 20 so judges see the timeout without waiting 90 s.

## Tests to add on your side
1. `/apply` with `manager_approved: true` resolves a pending approval and runs the plan once.
2. A timeout during an outage runs the emergency plan and the guardrail still re-validates it.
3. A replay that includes a timeout reproduces the same hash.
4. `AgentMessage` objects from `/ws` validate against the contract schema.
