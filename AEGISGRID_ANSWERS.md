# AegisGrid Twin — Telegram & Guardrail Analysis

## 1. Telegram Message Sending Paths

### A. LOOP-TRIGGERED EVENT path (clock_loop.py → manager_flow.py)

**Entry point:** `clock_loop.py:320-336` in `_autonomous_tick()`

1. `notify_manager_for_plan()` called with `trigger={..., "source": "autonomous"}` (clock_loop.py:330)
2. `manager_flow.py:78` → `force_approval = (source != "autonomous")` → `False` (autonomous events may not need approval)
3. `manager_flow.py:81-87` → Supersede any existing pending approval for same action
4. `manager_flow.py:89-100` → `return await raise_briefing(...)` with `force_approval=False`
5. `raise_briefing()` (manager_flow.py:25-26): `approvals.open(sel["action_id"], fb["action_id"] if fb else None, emergency, deadline_real_s, source=trigger.get("source", "autonomous"))` → `source="autonomous"`
6. `raise_briefing()` (manager_flow.py:37-57): 
   - `if telegram:` → checks `clock.telegram is not None`
   - `telegram.send_briefing(render_telegram(b), bid, need, source=trigger.get("source", "autonomous"))` 
   - Log: `MANAGER_FLOW: telegram_send source=autonomous briefing_id=<id> result=ok/failed_or_none` (main.py:51-53)

**Telegram client:** `clock.telegram` — initialized once at startup in `main.py:112-122` from env vars `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`. Same client object shared across all sessions.

### B. MANUALLY TRIGGERED EVENT path (POST /event from Playground)

**Entry point:** `main.py:478-500` in the event handler after `build_tiles()`

1. `notify_manager_for_plan()` called (main.py:480-496) with:
   - `trigger={kind: "event", source: "manual_event"}` (main.py:490, 495)
   - `source="manual_event"` (main.py:495)
2. `manager_flow.py:78` → `force_approval = (source != "autonomous")` → `True` (manual events always force approval)
3. `manager_flow.py:25-26`: `approvals.open(sel["action_id"], fb["action_id"] if fb else None, emergency, deadline_real_s, source="manual_event")`
4. `raise_briefing()` (manager_flow.py:37-57):
   - `if telegram:` → checks `clock.telegram is not None`
   - `telegram.send_briefing(render_telegram(b), bid, need, source=trigger.get("source", "autonomous"))` 
   - But: `clock.telegram is None` when env vars absent → **send_briefing never called**
   - Log: `MANAGER_FLOW: telegram_send source=manual_event briefing_id=<id> result=failed_or_none` (main.py:51-53) — only if telegram configured

**Divergence point:** The manual path and autonomous path diverge at `manager_flow.py:78` where `force_approval = (source != "autonomous")`. For manual events, approval is always forced. BUT the Telegram send in `raise_briefing()` is guarded by `if telegram:` which fails when `clock.telegram is None` (offline demo mode). Both paths have the same Telegram send code, but only the autonomous path may have Telegram configured in some deployment scenarios.

**Key difference:** Manual events always force `force_approval=True` (showing Approve/Reject buttons even when no limit breach), while autonomous events only force approval if Tier-2 curtailment or outage is detected.

## 2. Path-by-Path Trace to Telegram Send

### Manual path (POST /event, confirmed=true, Playground prompt/buttons):

| Step | File/Line | Action |
|---|---|---|
| 1 | `main.py:478-496` | `notify_manager_for_plan(plan, telegram=clock.telegram, ..., source="manual_event", ...)` |
| 2 | `manager_flow.py:78` | `force_approval = (source != "autonomous")` → `True` |
| 3 | `manager_flow.py:25-26` | `approvals.open(action_id, ..., source="manual_event")` — creates pending approval with 90s deadline |
| 4 | `manager_flow.py:37-57` | `if telegram:` → `clock.telegram is None` → **skip send_briefing** (offline demo) |
| 5 | `main.py:503-507` | `if clock.telegram is not None: register_callback_route(...)` — skipped when None |
| 6 | `main.py:510-512` | `if b["approval"]["required"] and b["approval"]["status"] == "pending": clock.freeze_for_decision()` — only if approval needed |
| 7 | `main.py:515-522` | Push briefing to WebSocket subscribers (always, regardless of Telegram) |

### Loop-triggered path (clock autonomous tick):

| Step | File/Line | Action |
|---|---|---|
| 1 | `clock_loop.py:320-336` | `notify_manager_for_plan(plan, telegram=self.telegram, ..., source="autonomous", ...)` |
| 2 | `manager_flow.py:78` | `force_approval = (source != "autonomous")` → `False` (may not need approval) |
| 3 | `manager_flow.py:25-26` | `approvals.open(action_id, ..., source="autonomous")` — creates pending approval only if needed |
| 4 | `manager_flow.py:37-57` | `if telegram:` → may be truthy if env vars set → `telegram.send_briefing(...)` |
| 5 | `clock_loop.py:338-345` | Register Telegram callback route for briefing_id |
| 6 | `clock_loop` main loop | Continues ticking; approval timeout `_watch()` fires at 90s → fallback |

## 3. `approvals.open()` Calls on Each Path

**Manual event path** (main.py:480):
```python
a = await approvals.open(
    sel["action_id"], 
    fb["action_id"] if fb else None, 
    emergency, 
    deadline_real_s, 
    source="manual_event"  # ← explicit source value
)
```

**Autonomous path** (clock_loop.py:320):
```python
b = await notify_manager_for_plan(
    plan,
    source="autonomous",  # ← passed through trigger
    ...
)
# Inside notify_manager_for_plan → raise_briefing:
a = await approvals.open(sel["action_id"], fb["action_id"] if fb else None, emergency, deadline_real_s, source="autonomous")
```

## 4. Telegram Client Initialization & Env Var Checks

**Init location:** `backend/app/main.py:112-122` (approximately):
```python
_TG_TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN")
_TG_CHAT = os.environ.get("TELEGRAM_CHAT_ID"
...
async def _startup_telegram():
    global TELEGRAM
    if _TG_TOKEN and _TG_CHAT:
        TELEGRAM = TelegramClient(_TG_TOKEN, _TG_CHAT)
    else:
        TELEGRAM = None  # no-op, offline demo
```

**Client identity:** `clock.telegram` is the **same TelegramClient instance** for all sessions, initialized once at startup. Both the manual event path (main.py) and autonomous path (clock_loop.py) reference `clock.telegram`.

**Env var check:** `TelegramClient.__init__()` (telegram.py:63-73) requires `token` and `chat_id`. If either is missing/falsy, the client is created but `send_briefing` will fail or no-op. The check `if _TG_TOKEN and _TG_CHAT` in main.py sets `TELEGRAM = None` when vars are absent, making `clock.telegram is None`.

**Are they the same object?** Yes — `clock.telegram` is a single global instance shared by both paths.

## 5. Expected Log Lines on Manual Path (if send worked)

If `clock.telegram` were configured (env vars set), the expected log sequence on the manual path would be:

1. `MANAGER_FLOW: telegram_send source=manual_event briefing_id=<hex> need=<true|false> result=ok` — main.py:51-53 (on success)
   - Or: `MANAGER_FLOW: telegram_send source=manual_event briefing_id=<hex> need=<true|false> result=failed_or_none` — on failure
2. `log.info("telegram_send source=%s briefing_id=%s need=%s result=%s", "manual_event", bid, need, "ok" if ok else "failed_or_none")` — main.py:51-53

**Missing line on current path:** The `telegram_send` log line is **never reached** because `clock.telegram is None` when env vars are absent. The code path enters `if telegram:` at manager_flow.py:37 but the condition is False, so send_briefing is never called and no telegram-specific log lines are produced.

## 6. Root Cause + Smallest Fix

**Root cause (one sentence):** The Telegram client (`clock.telegram`) is initialized exclusively from environment variables `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`, which are absent in the offline demo environment, so `clock.telegram is None` and `send_briefing` is never called on either path.

**Smallest fix (diff in text):** Add a Telegram briefing send guard in `main.py` after the `notify_manager_for_plan` call, checking the same env vars:

```diff
# After main.py line 496 (end of notify_manager_for_plan try block), add:
if clock.telegram is not None and b["approval"]["required"]:
    await clock.telegram.send_briefing(
        render_telegram(b), b["briefing_id"], b["approval"]["required"],
        source="manual_event"
    )
```

Or, more minimally, change the guard in `manager_flow.py:37` from `if telegram:` to also check the source, but the above diff is smallest since it only adds the send call where it's currently missing on the manual path.

---

## Guardrail Card Computations

### Generator Fuel Card (from `frontend/src/state/guardrails.ts:222-238`)

**Value:** `state.gen_fuel_hours` (e.g., 8.0 h)

**Limit:** `GEN_LOW_FUEL_H` from contractData (e.g., 2.0 h)

**Limit label:** `low < ${GEN_LOW_FUEL_H.toFixed(1)} h` → `low < 2.0 h`

**Warning/breach thresholds:**
- `warnAt: GEN_LOW_FUEL_H` (2.0 h)
- `breachAt: 1e-9` (effectively 0 h)
- `higherIsWorse: false` — lower fuel is worse

**Status logic** (guardrails.ts:78-82):
```javascript
if (higherIsWorse) {
    status = value >= breachAt ? "breach" : value >= warnAt ? "warn" : "ok";
} else {
    status = value <= breachAt ? "breach" : value < warnAt ? "warn" : "ok";
}
```
For gen_fuel (`higherIsWorse: false`):
- `gen_fuel_hours <= 1e-9` → `breach`
- `gen_fuel_hours < GEN_LOW_FUEL_H` (e.g., < 2.0) → `warn`
- `gen_fuel_hours >= GEN_LOW_FUEL_H` → `ok`

**Margin computation** (guardrails.ts:87):
```javascript
const margin = higherIsWorse ? value - partial.limit : partial.limit - value;
```
For gen_fuel: `margin = GEN_LOW_FUEL_H - state.gen_fuel_hours`
- If `gen_fuel_hours = 8.0`, `GEN_LOW_FUEL_H = 2.0`: `margin = 2.0 - 8.0 = -6.0`
- If `gen_fuel_hours = 2.0`: `margin = 2.0 - 2.0 = 0.0`
- If `gen_fuel_hours = 1.0`: `margin = 2.0 - 1.0 = +1.0`

**UI display** (GuardrailPanel.tsx:46-51):
```javascript
${reading.margin >= 0 ? "+" : ""}${reading.margin.toFixed(reading.unit === "m" || reading.unit === "pu" ? 2 : 0)} ${reading.unit}
```
For gen_fuel (unit="h"), with margin=-6.0: displays `"-6 h"`; with margin=+2.0: displays `"+2 h"`.

**Note on user's discrepancy:** The user reports the Generator card shows "8.0 h with '+2 h' margin and 'low < 2.0 h'". With the code's margin formula (`limit - value`), 8.0 h should show "-6 h" if limit=2.0. The "+2 h" suggests either `GEN_LOW_FUEL_H=10.0` (margin=10-8=+2) or the margin is computed as `value - limit` somewhere. The code evidence shows `margin = GEN_LOW_FUEL_H - gen_fuel_hours`; a mismatch between the displayed value and this formula should be investigated.

### Bus Voltage Card (from `frontend/src/state/guardrails.ts:239-253`)

**Value:** `state.bus_voltage_pu` (per-unit, e.g., 1.01 pu)

**Limit:** `BUS_VOLTAGE_WARN_PU` from contractData (warn limit)

**Limit label:** `warn < ${BUS_VOLTAGE_WARN_PU.toFixed(2)} pu`

**Warning/breach thresholds:**
- `warnAt: BUS_VOLTAGE_WARN_PU`
- `breachAt: BUS_VOLTAGE_MIN_PU` (lower breach threshold)
- `higherIsWorse: false` — for voltage, below minimum is worse

**Status logic** (guardrails.ts:78-82):
```javascript
status = value <= breachAt ? "breach" : value < warnAt ? "warn" : "ok"
```
- `bus_voltage_pu <= BUS_VOLTAGE_MIN_PU` → `breach` (e.g., <= 0.8 pu)
- `BUS_VOLTAGE_MIN_PU < bus_voltage_pu < BUS_VOLTAGE_WARN_PU` → `warn` (e.g., 0.8-0.9 pu)
- `bus_voltage_pu >= BUS_VOLTAGE_WARN_PU` → `ok`

**Margin computation:**
```javascript
const margin = higherIsWorse ? value - partial.limit : partial.limit - value;
```
For bus_voltage (`higherIsWorse: false`): `margin = BUS_VOLTAGE_WARN_PU - state.bus_voltage_pu`
- If `bus_voltage_pu = 1.01`, `BUS_VOLTAGE_WARN_PU = 1.05`: `margin = 1.05 - 1.01 = +0.04` → positive, safe
- If `bus_voltage_pu = 0.90`, `BUS_VOLTAGE_WARN_PU = 1.05`: `margin = 1.05 - 0.90 = +0.15` → positive
- If `bus_voltage_pu = 0.85`, `BUS_VOLTAGE_WARN_PU = 1.05`: `margin = 1.05 - 0.85 = +0.20` → positive

**But wait** — the sim.py code (line 608-627) computes voltage margin differently:
```javascript
voltage_low_margin = self.bus_voltage_pu - 0.85
voltage_high_margin = 1.05 - self.bus_voltage_pu
voltage_margin = min(voltage_low_margin, voltage_high_margin)
```
This gives the distance to the **nearest** limit (0.85 or 1.05), always positive when within [0.85, 1.05].

**UI display** (GuardrailPanel.tsx:46-51): For voltage (unit="pu"), displays `${reading.margin >= 0 ? "+" : ""}${reading.margin.toFixed(2)} pu`
- margin=+0.04 → `"+0.04 pu"`
- margin=+0.15 → `"+0.15 pu"`

**Voltage warn/breach thresholds from visual_thresholds** (api_contract.json:1693-1728):
- Warning at 0.90/1.00 pu (breakpoints for house dimming)
- Breach at 0.85/1.05 pu
- The guardrails.ts uses `BUS_VOLTAGE_WARN_PU` and `BUS_VOLTAGE_MIN_PU` which should map to these

### 8 Stages vs 7 Stages

**UI says 8 stages:** The `AgentThinking.tsx` component header (line 59) states: "deterministic 8-stage physics & guardrail reasoning". The `STAGE_LABELS` in `terminology.ts:71-104` defines exactly 8 stages:

1. `detect` — Detect Risk
2. `generate` — Generate Options
3. `simulate_nominal` — Normal Forecast (15 min)
4. `simulate_worst` — Worst-Case Stress Test
5. `guardrail` — Safety Guardrail Filter
6. `rank` — Rank Safe Plans
7. `select` — Select Best Plan
8. `approval` — Operator Approval Check

**Code defines:** The planner trace in `planner.py` records the agent's work stages. The contract `trace_stages` (v2.4) references 7 stages, but the actual trace typically includes:

- If both nominal and worst-case simulations are recorded: 8 steps (detect → generate → simulate_nominal → simulate_worst → guardrail → rank → select → approval)
- If simulate is combined: 7 steps

**The STAGE_LABELS always has 8 entries** and the UI consistently presents 8 stages. The planner trace may have 7 or 8 entries depending on whether nominal and worst-case simulations are recorded as separate steps. The user-visible count is **8 stages** matching the 8 `STAGE_LABELS`.
