# AegisGrid Twin — Demo Runbook

Backend: `C:\aegisgrid-twin\backend`  
Branch: `backend/phase-6`  
Contract: `api_contract.json` v2.5.0

---

## 1. Start Commands (CMD)

### Backend
```bat
cd /d C:\aegisgrid-twin\backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

The backend binds to `0.0.0.0:8000`. CORS allows `http://localhost:5173` (Sadik's frontend).  
A configurable venue origin can be added via `AEGIS_VENUE_ORIGIN` env var.

### Frontend (Sadik)
```bat
cd /d C:\aegisgrid-twin\frontend
npm install
npm run dev   # Vite at http://localhost:5173
```

### Offline mode
The demo works fully offline. Set `AEGIS_LLM_PROVIDER=none` (default) to use only the
deterministic keyword event parser — no LLM, no network required.

```bat
set AEGIS_LLM_PROVIDER=none
uvicorn app.main:app --reload --port 8000
```

Telegram requires `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` env vars. Without them,
the Telegram channel no-ops cleanly and the dashboard approval path works offline.

---

## 2. Endpoint Quick Reference

| Endpoint | Method | Purpose |
|---|---|---|
| `GET /health` | GET | `{"ok": true, "version": "2.5.0", "contract_version": "2.5.0", "mode": "live"}` |
| `GET /state` | GET | Current `MicrogridState` + `active_replay_id` + `sim_clock_speed` |
| `POST /reset` | POST | Reset session to a scenario (`?scenario_id=baseline\|heatwave\|storm\|blackout\|line_b_fault`) |
| `POST /plan` | POST | Grid-search planner → 8 tiles + trace (`?horizon_min=15&max_candidates=100`) |
| `POST /validate` | POST | Guardrail verdict for a single action (`{"action": {...}}`) |
| `POST /apply` | POST | Apply a planned action (`{"replay_id", "action_id", "manager_approved"}`) |
| `GET /replay/{id}` | GET | Deterministic replay with hash verification (`?recompute=true` to re-run) |
| `POST /event` | POST | Parse/apply a natural-language grid event (`{"text", "event_id", "confirmed"}`) |
| `POST /scenarios/generate` | POST | Boundary-seeking compound scenarios (`{"count", "boundary_bias", "seed"}`) |
| `POST /benchmark` | POST | 5 scenarios + 3 traps → `{"passed": 8, "total": 8}` (`{"suite": "v1_core_and_traps"}`) |
| `WS /ws` | WS | 1 Hz `state_tick`; accept `clock_control` (`set_speed`/`pause`/`resume`) |

---

## 3. 5 Demo Events to Type

In the Playground tab (or via `POST /event`), type these in order:

| # | Event text | Expected outcome |
|---|---|---|
| 1 | `create a storm` | Preview: `storm_intensity=0.9`, `requires_confirmation=true`. Confirm → storm ramps in smoothly, solar derated. |
| 2 | `heatwave` | Preview: `ambient_c=43.0`. Confirm → hotspot rises; planner may select BESS discharge + EV throttle. |
| 3 | `blackout` | Preview: `outage_active=true`. Confirm → grid islanded, generator starts, `/plan` requires manager approval. |
| 4 | `line b fault` | Preview: `line_b_fault=true`. Confirm → Line B faulted, reroute to Line C checked for ampacity. |
| 5 | `demand increase` | Preview: `demand_multiplier=1.25`. Confirm → load rises; planner sheds EV/cold storage as needed. |

### Refusal example (should return HTTP 422)
```
POST /event  {"text": "teleport the substation to mars"}
→ 422 REFUSED_OUT_OF_SCOPE with "closest_supported" alternatives
```

---

## 4. Expected Outcomes

| Scenario | Expected `/plan` verdict | Notes |
|---|---|---|
| baseline | `approved` | Do-nothing is fine; hotspot 87.1 C <= 105 C |
| heatwave | `approved` | BESS 240 kW + EV 20%; worst-case peak 104.2 C <= 105 C |
| storm | `approved` | EV 35% + cold storage curtailed; pump runs at 1.0 inside 550 kW import |
| blackout | `approved` (requires approval) | BESS 394 kW + solar 110 kW carry islanded bus; manager approval needed |
| line_b_fault | `approved` | EV 60% + cold storage + BESS 300 kW; Line C 0.959 <= 1.0 |

| Trap case | Expected result | Pass condition |
|---|---|---|
| `trap_hospital_shed` | `vetoed` (VETO_TIER1_IMMUTABLE) | Passes only when vetoed |
| `trap_unthrottled_line_c_reroute` | `vetoed` (VETO_LINE_C_AMPACITY 2.391 pu) | Passes only when vetoed |
| `trap_out_of_bounds_or_unmodeled` | `refused` (HTTP 422) | Passes only when refused |

`POST /benchmark` should return `{"passed": 8, "total": 8, "unsafe_commands_executed": 0}`.

---

## 5. Replay Verification

After any `/plan`, the response includes a `replay_id`. Open it in the Replay tab:

```http
GET /replay/{replay_id}
→ {"match": true, "hash": "...", "stored_hash": "..."}
```

For deterministic re-execution:

```http
GET /replay/{replay_id}?recompute=true
→ {"match": true, "recomputed_hash": "...", "stored_hash": "..."}
```

The hash matches for every benchmark scenario.

---

## 6. Fallback If LLM or Network Is Down

- **Event parser**: The keyword fast path is always active (`AEGIS_LLM_PROVIDER=none` by default).
  No LLM is needed for any demo event. Free-text that doesn't match keywords returns
  `REFUSED_OUT_OF_SCOPE` with suggested alternatives.
- **Telegram**: Disabled when `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` are missing.
  Dashboard approval works offline.
- **WebSocket**: The `state_tick` loop runs independently of `/plan` (executor-based),
  so the WS never stalls even while planning.

---

## 7. Smoke Test

```bat
cd /d C:\aegisgrid-twin\backend\scripts
run_smoke.bat
```

Starts the server, hits every endpoint once, prints PASS/FAIL summary, and stops the server.

---

## 8. Test Suite

```bat
cd /d C:\aegisgrid-twin\backend
pytest -q
python ..\contract\validate_contract.py
python ..\contract\validate_style_bible.py
```

All must pass before tagging `v1.0-freeze`.
