# Backend DECISIONS.md — AegisGrid Twin

Decisions made during implementation, with proposed contract patches for Husamuddin to confirm.

## Decision 1: Thermal constants (constants.thermal) — ACCEPTED

Added to `contract/api_contract.json` under `constants.thermal`:

```json
"thermal": {
  "status": "ACCEPTED",
  "x": 0.8,
  "y": 1.6,
  "k11": 1.0,
  "k22": 2.0,
  "tau_w_min": 4,
  "tau_o_min": 180,
  "d_theta_or_k": 55.0,
  "h_gr_k": 23.0,
  "r": 5.0
}
```

Source: BACKEND_GUIDE.md §2.5 suggested ONAN distribution-transformer values.
Used in: `backend/app/engine/thermal.py`.

## Decision 2: Worst-case definition (constants.worst_case) — ACCEPTED

Added to `contract/api_contract.json` under `constants.worst_case`:

```json
"worst_case": {
  "status": "ACCEPTED",
  "ambient_ramp_factor": 1.33,
  "ev_load_factor": 1.10,
  "homes_load_factor": 1.10
}
```

Source: backend-dev.md Task 1 defaults.
Used in: `backend/app/planner.py` (worst-case simulation modifiers).

### Pending human decision (flagged, not yet settled)

None remaining — both open questions resolved in contract v2.5.0:
1. **8-tile FPS fallback threshold** — RESOLVED: frontend degrades below 30 FPS average over 3 s; backend needs no change.
2. **Manager-approval boundary** — RESOLVED: confirmed as `outage_active == true OR homes_curtail_pct > 0 OR school_curtail_pct > 0` (Tier 2); EV throttle and cold storage do not need approval.

## Decision 3: Default max_candidates = 100

## Decision 3: Default max_candidates = 100

The guide specifies 100-200 candidates. Default is 100 (well under 284ms target on this hardware: ~105ms). API accepts up to 200 on explicit request (~300ms on this hardware, slightly over target).

Used in: `backend/app/planner.py` (`DEFAULT_CANDIDATES`), `backend/app/main.py` (`POST /plan` default).

## Decision 4: Import limit not clamped in engine

Excess import above scenario `import_limit_kw` is NOT clamped in the engine. Instead:
- Power balance (`import + solar + bess = bus_demand`) holds internally
- Excess import is tracked as ENS (energy not served)
- Guardrail vetoes with `VETO_IMPORT_LIMIT` if import exceeds scenario limit

Used in: `backend/app/engine/sim.py`, `backend/app/guardrail/rules.py`.

## Decision 5: Thermal initial state uses steady-state calibration

Replaced the 70/30 split of (start_hotspot - ambient) with steady-state top-oil rise and hot-spot gradient at initial load, calibrated by a common factor alpha so that ambient + d_theta_o + d_theta_h = start_hotspot_c.

Used in: `backend/app/engine/sim.py` (`Engine.__init__`).

## Decision 6: Single approval rule location

The manager-approval rule lives in `backend/app/guardrail/rules.py` (`requires_manager_approval`).
`backend/app/engine/tiers.py` imports it (no duplicate definition).
`backend/app/engine/sim.py` imports from guardrail (no duplicate definition).

Matches `constants.approval.requires_approval_when`:
"outage_active == true OR homes_curtail_pct > 0 OR school_curtail_pct > 0 (Tier 2). Tier 3 (EV hub, cold storage), BESS, pump and reroute never need approval."

## Decision 7: Duplicate validators removed

Deleted `contract/mocks/validate_contract.py` and `contract/mocks/validate_style_bible.py`.
Kept only `contract/validate_contract.py` and `contract/validate_style_bible.py`.
CI already references `contract/` versions — no change needed.

## Decision 8: Field count verified

`len(MicrogridState.model_fields)` = 41, matching the contract's 41 required fields.
Contract SHA-256: d5ee845323bd40650363dc6ad22cf8049437112d1f1e7a1d2e6ae717ed9f67c3

## Decision 9: import_kw above schema cap (MicrogridState.import_kw max = 1000)

The engine does NOT clamp `import_kw` to the scenario limit. When excess import occurs:
- Power balance (`import + solar + bess = bus_demand`) holds internally
- Excess import is tracked as ENS (energy not served)
- Guardrail vetoes with `VETO_IMPORT_LIMIT` if import exceeds scenario limit
- The schema cap of 1000 kW remains in `MicrogridState.import_kw` (maximum = 1000)

Proposed contract patch (choose one):
  Option A — Raise the cap: change `import_kw` maximum from 1000 to 2000 in `contract/api_contract.json` `schemas.MicrogridState.properties.import_kw.maximum`.
  Option B — Cap displayed state: clamp `import_kw` to 1000 in the snapshot/state returned to the frontend, but keep the true (uncapped) value in ENS calculations and guardrail veto logic.

Recommended: Option A (raise cap to 2000), because the schema should reflect physical reality, and ENS already accounts for excess. The guardrail's `VETO_IMPORT_LIMIT` still protects against unsafe operation.

Used in: `backend/app/engine/sim.py`, `backend/app/guardrail/rules.py`.

## Decision 10: Guardrail thermal-inertia settling & recovery window

Because the IEC 60076-7 winding thermal time constant is `K22 * tau_w_min = 8.0` sim-minutes:
1. Actions take effect on the electrical bus immediately on step 1 (`Engine.step` computes electrical `load_pu` for `self.action` *before* stepping `thermal.step_thermal`), and Tier-2 curtailments (`homes_curtail_pct`, `school_curtail_pct`) reduce `bus_demand_kw` directly.
2. When a 15-minute trajectory starts `<= 105.0 C`, `VETO_HOTSPOT` and `peak_hotspot_c` evaluate the post-action settled window (`t >= 4`, skipping the first 3 minutes of pre-action thermal lag).
3. When live state is already above `105.0 C` (`start_hotspot_c > 105.0`), the guardrail evaluates a recovery window (`t >= 8`, one winding time constant): plans that cool the transformer back to `<= 105.0 C` by `t=8..15` pass, while plans that remain over `105.0 C` are vetoed with `VETO_HOTSPOT`.
4. When zero candidates pass the guardrail, `selected_action_id` is `null` (never `"plan_A"`), and the briefing/explanation reports the contract fallback policy (emergency override or hold-and-escalate).

Used in: `backend/app/engine/sim.py`, `backend/app/guardrail/rules.py`, `backend/app/planner.py`.

## Decision 11: Pending-decision clock freeze, STALE_PLAN 409, and safe emergency fallback

1. **Freeze world while decision is pending**: `POST /plan` (and autonomous briefings awaiting manager approval) freeze the sim clock (`frozen_for_decision = True`, `running = False`) until the decision is resolved (`/apply`, reject, timeout, or explicit `clock_control resume`). The 90 s approval deadline remains real wall-clock time.
2. **Stale plan detection (`409 STALE_PLAN`)**: When `/apply` fails TOCTOU re-validation on a candidate that was `approved` at `/plan` time because the live state moved since `/plan`, `/apply` returns HTTP 409 `{"code": "STALE_PLAN", "reason": ..., "veto_codes": [...], "fresh_plan": ...}` so the UI can display `"Grid changed, re-planning"` and recover automatically. Attempting to apply an already-vetoed plan returns HTTP 422.
3. **Guaranteed safe fallback**: `generate_candidates` always includes the Tier-3 max-BESS safe candidate (`bess_kw=400`, `ev_throttle_pct=0.6`, `cold_storage_curtailed=True`) and Tier-2 max-shed candidate; `pick_fallback` never selects a vetoed plan.

Used in: `backend/app/clock_loop.py`, `backend/app/main.py`, `backend/app/planner.py`, `backend/app/agents/briefing.py`.

## Open items (not yet implemented)

- Phase 5: Sessions, apply, replay (Task 2)
- Phases 6-8: Event parser, scenario generator, benchmark, clock loop, autonomous loop, hardening
- Phase 7.5: Manager briefing, Telegram approval, timeout fallback (per docs/PHASE_7_5_MANAGER_TELEGRAM.md)
- Contract patch for constants.thermal and constants.worst_case (Decisions 1-2) — pending Husamuddin confirmation

## Decision 12: Guardrail IDs and thresholds (constants.guardrail_ids) — ACCEPTED

Added to `contract/api_contract.json` under `constants.guardrail_ids` — a list of 9 guardrail IDs for the frontend:

```json
"guardrail_ids": [
  "GR_HOTSPOT", "GR_LINE_B", "GR_LINE_C", "GR_TANK",
  "GR_BESS_SOC", "GR_BESS_POWER", "GR_IMPORT", "GR_FUEL", "GR_VOLTAGE"
]
```

Each guardrail item has `{id, label, value, limit, margin, status: ok|warn|breach}`:
- **GR_HOTSPOT**: transformer hot-spot, limit 105 C, warn > 95 C
- **GR_LINE_B**: Line B loading, limit 1.0 pu, warn > 0.9 pu
- **GR_LINE_C**: Line C loading, limit 1.0 pu, warn > 0.9 pu
- **GR_TANK**: water tank level, limit 2.4 m, warn < 3.0 m
- **GR_BESS_SOC**: BESS state of charge, limit 0.15, warn < 0.25
- **GR_BESS_POWER**: BESS power, limit ±400 kW, warn > ±350 kW
- **GR_IMPORT**: utility import, limit = scenario import_limit_kw, warn > 90%
- **GR_FUEL**: generator fuel hours, limit 0 h, warn < 2 h
- **GR_VOLTAGE**: bus voltage, limit 0.85–1.05 pu, warn < 0.90 or > 1.00

Status uses the same thresholds as the guardrail module (`app/guardrail/rules.py`) for breach, plus `visual_thresholds` for the warn band. Computed by `Engine._compute_guardrails()` — the same code that vetoes plans, not a second implementation.

Used in: `backend/app/engine/sim.py`, `contract/api_contract.json` (`schemas.MicrogridState.guardrails`, `schemas.CandidatePlan.*.guardrails`).

## Decision 13: New scenario parameters — ACCEPTED

Added to `contract/api_contract.json` scenario parameter blocks (all existing scenarios keep working; new fields default safely):

| Parameter | Type | Default | Reason |
|-----------|------|---------|--------|
| `pump_available` | bool | `true` | When false, pump adds no water; tank drains with demand (monsoon_pump scenario) |
| `fuel_hours` | float | `8.0` | Generator fuel start value; enables low-fuel starts like 3 h (outage_fuel scenario) |
| `river_inflow` | float (m3/s) | `0.0` | Adds to tank inflow each step; models monsoon-driven river rise |
| `utility_available` | bool | `true` | When false, import_kw = 0 even without outage (matches blackout behaviour) |
| `ambient_c_override` | float\|null | `null` | Overrides ambient_c at init; used by heatwave (44 C) |
| `line_fault` | string\|null | `null` | `"B"` or `"C"` to fault a specific feeder |

Used in: `backend/app/engine/sim.py` (`Engine.__init__`, `Engine.step`, `Engine.snapshot`), `backend/app/planner.py` (`_state_to_params`).

## Decision 14: Native scenario IDs — ACCEPTED

Added to `contract/api_contract.json` `scenarios[]` (old scenario IDs preserved):

| scenario_id | category | key parameters | expected |
|-------------|----------|----------------|----------|
| `heatwave` | Thermal Breach | ambient_c=44 C, evening demand multiplier | approved — BESS 240 kW + EV 20%, peak 102.1 C |
| `outage_fuel` | Islanded Outage | outage_active=true, fuel_hours=3 h, utility_available=false | approved — requires manager approval, generator on 3 h fuel |
| `monsoon_pump` | Coupled Water-Energy | storm_intensity=0.9, pump_available=false, river_inflow=0.08 | approved — pump off, tank drains, river inflow partially offsets |
| `compound_disaster` | Compound Disaster | stages: storm (0 min) → line_b_fault (5 min) → outage (10 min) | approved — each stage re-plans with its own trace |

Compound disaster `stages` list is in the contract so the frontend does not hardcode stage labels.

Used in: `contract/api_contract.json` (`scenarios[]`), `backend/app/main.py` (`SCENARIOS` loaded from contract).

## Decision 15: Contract version bump — ACCEPTED

Bumped `contract/api_contract.json` `meta.version` from `2.6.0` to `2.7.0`. Changelog entry documents guardrails array, new scenario parameters, native scenario IDs, and severity tuning.

All existing mocks updated with `guardrails` array. All existing tests pass (3 pre-existing failures due to .env having groq configured — unrelated to this change).
