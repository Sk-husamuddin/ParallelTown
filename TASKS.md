# Backend Implementation Tasks — AegisGrid Twin

Source: backend-dev.md + backend/BACKEND_GUIDE.md + contract/api_contract.json v2.4.0.
Owner: lead (root agent). Work directory: C:\aegisgrid-twin\backend.
Rules file: AGENTS.md (read before writing code).

## Task 0 — Fixes from review (do before Phase 4) — DONE

- [x] Fix 1: Deleted duplicate validators contract/mocks/validate_contract.py and contract/mocks/validate_style_bible.py; kept contract/ copies; CI already runs contract/ versions
- [x] Fix 2: len(MicrogridState.model_fields) = 41 (matches contract); SHA-256 of contract = d5ee845323bd40650363dc6ad22cf8049437112d1f1e7a1d2e6ae717ed9f67c3
- [x] Fix 3: One approval rule — kept in guardrail/rules.py, tiers.py imports it, sim.py imports from guardrail
- [x] Fix 4: Removed silent import clamp from engine; excess import = unserved load (ENS tracked via ens_kwh); guardrail vetoes with VETO_IMPORT_LIMIT; power balance holds internally
- [x] Fix 5: Thermal initial state — replaced 70/30 split with steady-state calibration to scenario start_hotspot_c; added test per scenario (in test_engine_vs_mocks.py)

## Task 1 — Phase 4 simulator, planner, selection, real POST /plan — DONE — committed

- [x] backend/app/agents/ranking.py — rank_key tuple, pick_best
- [x] backend/app/planner.py — simulate(), seeded candidate grid, nominal/worst-case eval, 8 tiles
- [x] Real POST /plan replacing mock — valid PlanResponse with replay_id, compute_ms, 8 tiles, selected_tile, explanation
- [x] Tests: determinism, exactly 8 tiles, verdicts match contract expected for 5 scenarios + 3 traps, compute_ms < 284 ms for default candidates (100)
- [x] Default max_candidates = 100 (within guide's 100-200 range), API accepts up to 200 on request

## Task 2 — Phase 5 sessions, apply, replay — DONE — committed

- [x] Sessions keyed by X-Session-Id (default "default"), POST /reset {scenario_id}
- [x] backend/app/replay/hashing.py (round_floats, canonical, sha256_hex)
- [x] POST /apply, GET /replay/{replay_id}, POST /validate
- [x] Tests: /plan -> /apply -> /replay match: true, 3x in a row and after rebuild
- [x] Agent thinking trace (contract v2.4): planner records one step per stage (detect, generate, simulate_nominal, simulate_worst, guardrail, rank, select, approval) with real counts and templated text
- [x] Guardrail counts add up: vetoed = sum of VETO_* codes, all codes in constants.veto_codes
- [x] elapsed_ms and compute_ms excluded from replay hash; original trace stored with replay; GET /replay/{id} returns stored trace and tiles
- [x] Approval step uses constants.approval and guardrail's approval rule; detail states deadline and fallback when approval required

## Documentation — DONE

- [x] AGENTS.md — backend rules, phase conventions, testing rules, git workflow, open decisions

## Task 3 — Phase 6: Event parser, scenario generator, benchmark — DONE — committed

- [x] backend/app/event_parser.py — two-stage POST /event parser (keyword fast path + optional LLM behind AEGIS_LLM_PROVIDER, 4s timeout, graceful fallback)
- [x] backend/app/scenario_gen.py — POST /scenarios/generate boundary-seeking compound scenarios, seeded, deterministic, ~3s time budget
- [x] backend/app/benchmark.py — POST /benchmark: 5 canonical scenarios + 3 trap cases, 8/8, trap cases pass only when vetoed/refused
- [x] POST /event endpoint — preview/confirmed flow, 422 refusal with reason + closest supported
- [x] GET /replay/{id}?recompute=true — re-run planner from stored state + seed, compare hash
- [x] Replay hash stored at /plan time (not lazily on /replay)
- [x] Trace honesty — simulate_nominal and simulate_worst timed separately (no 50/50 apportionment)
- [x] POST /validate wired — action in, verdict + veto codes + worst-case peak hotspot out
- [x] Contract: constants.thermal + constants.worst_case added (status ACCEPTED); FPS threshold + approval boundary flagged for human decision
- [x] docs/API_EXAMPLES.md — /validate, /event, /scenarios/generate, /benchmark example calls
- [x] tests/test_phase6.py — event keyword coverage, 422 refusals, event->engine state, scenario determinism, benchmark 8/8, hash stored at /plan, recompute match, /validate contract

## Task 4 — Phase 7: Live clock loop and autonomous loop — DONE — committed

- [x] backend/app/clock_loop.py — per-session SessionClock: real-time clock loop stepping Engine at sim_speed, autonomous loop every 10 sim-min
- [x] Event-driven triggers: hotspot within 5 C of 105 C limit, outage_active, tank near min (2.9 m), line near overload (0.90 pu), BESS low (< 0.25)
- [x] Cooldown prevents re-trigger every tick (10 sim-min interval)
- [x] ManagerBriefing via raise_briefing: dashboard + Telegram approval, 90 s deadline, fallback on reject/timeout
- [x] Telegram no-ops cleanly with no credentials (disabled when env missing)
- [x] WebSocket state_tick at 1 Hz never stalls — /plan and autonomous loop run in thread executor (asyncio.wait FIRST_COMPLETED stops clock on disconnect)
- [x] Smooth storm ramp (0.05/min toward target), correct day/night via sim_hour, solar 0 at night
- [x] clock_control set_speed/pause/resume works; reset returns to clean deterministic start

## tests/test_phase6.py — 83 tests including:
- clock determinism (same seed → identical trajectories)
- solar exactly 0 at night (03:00, 21:00)
- storm ramp is smooth (not a step)
- autonomous trigger hotspot margin / no trigger when safe / cooldown
- WS tick cadence under load (tick continues during /plan)
- clock_control pause/resume/set_speed
- reset deterministic start

## Task 5 — Phase 8: Hardening and freeze — DONE — committed (v1.0-freeze at 7092c16)

## Task 6 — Phase 9: LLM + Telegram integration (contract v2.6.0) — DONE — committed

- backend/app/llm/ — provider interface (complete_json/complete_text), adapters none/mock/gemini/anthropic (httpx, no heavy SDKs), LLMClient with 4s hard timeout + one retry, typed LLMUnavailable; no prompts/keys logged
- backend/app/event_parser.py — Stage 1 fast path first, Stage 2 LLM only when unmodeled; closed event list + bounds; rejects invalid JSON/unknown event id/out-of-bounds (no silent clamp); 422 REFUSED_OUT_OF_SCOPE with reason + closest alternative; prompt-injection refused/harmless; response includes `parser: fast_path|llm|refused`
- backend/app/narrator.py — narrate_briefing/narrate_explanation from structured facts only; numbers-must-match check (invented numbers -> template fallback); per-replay_id in-memory cache (identical text); narration NOT in replay hash; `narration_source: llm|template`; lazy after /plan (no /plan latency); none provider -> template fallback
- backend/app/notify/telegram.py — hardened: rate-limit + dedup cooldown, HMAC-signed/server-side callback data (a:briefing_id:y|n), only configured chat id decides, first answer wins (via ApprovalService), background long-polling task (never blocks WS), plain-text sends, check_reachable(), no secrets
- backend/app/telegram_test.py — CLI helper `python -m app.telegram_test` sends a test message (no-ops without creds)
- app/main.py — GET /health/integrations (no secrets), Telegram startup/shutdown polling, /event returns `parser`
- contract/api_contract.json — bumped to v2.6.0; optional EventResponse.parser + ManagerBriefing.narration_source; additive-only; validate_contract.py passes
- docs/INTEGRATIONS.md — Telegram bot setup (BotFather, chat id), env vars in CMD, provider selection, offline fallback
- backend/.env.example — all vars with examples
- tests/test_phase9.py — 31 offline tests (LLM providers, parser injection/bounds/out-of-bounds, narrator number-check/cache/template, Telegram mock HTTP wrong-chat/first-answer/dedup/cooldown/reachable, health no secrets)

## tests/test_phase9.py — 31 tests including:
- LLM provider layer (none/mock/gemini/anthropic adapters, timeout, retry, LLMUnavailable, no-secrets-logged)
- Event parser Stage 2 (valid JSON -> parser llm; invalid JSON/wrong id/out-of-bounds -> refusal; injection strings; parser field)
- Narrator (numbers-must-match -> template fallback; cache identical text; invented number -> template; llm path uses fact numbers)
- Telegram mock HTTP (message formats, no-op without config, wrong chat ignored, first answer wins, dedup cooldown, reachable no secrets)
- /health/integrations returns no secrets

## DECISIONS.md — UPDATED (thermal/worst_case ACCEPTED, FPS threshold + approval boundary flagged)
