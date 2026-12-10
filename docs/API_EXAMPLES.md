# API Examples — AegisGrid Twin Backend

## POST /validate — Guardrail verdict for a single action

A UI can call `/validate` to check whether a proposed plan action is safe before
submitting it to `/plan` or `/apply`.  The request body is a single action
(matching `CandidatePlan.parameters`).  The response returns the guardrail
verdict, veto codes, and predicted nominal + worst-case results (including the
worst-case peak hotspot).

### Example request

```http
POST /validate
Content-Type: application/json

{
  "action": {
    "bess_kw": 240.0,
    "ev_throttle_pct": 0.2,
    "cold_storage_curtailed": false,
    "pump_pct": 1.0,
    "homes_curtail_pct": 0.0,
    "school_curtail_pct": 0.0,
    "reroute_to_line_c": false
  }
}
```

### Example response (approved)

```json
{
  "verdict": "approved",
  "veto_reason": null,
  "veto_codes": [],
  "nominal_result": {
    "peak_hotspot_c": 99.2,
    "max_line_b_pu": 0.67,
    "max_line_c_pu": 0.72,
    "min_voltage_pu": 0.986,
    "min_tank_m": 5.2,
    "energy_not_served_kwh": 0.0
  },
  "worst_case_result": {
    "peak_hotspot_c": 104.2,
    "max_line_b_pu": 0.74,
    "max_line_c_pu": 0.79,
    "min_voltage_pu": 0.984,
    "min_tank_m": 5.2,
    "energy_not_served_kwh": 0.0
  }
}
```

### Example response (vetoed)

```json
{
  "verdict": "vetoed",
  "veto_reason": "VETO_HOTSPOT",
  "veto_codes": ["VETO_HOTSPOT"],
  "nominal_result": { ... },
  "worst_case_result": {
    "peak_hotspot_c": 108.9,
    ...
  }
}
```

### Example response (refused / out of scope)

```http
POST /validate
Content-Type: application/json

{
  "action": { "ev_throttle_pct": 1.5 }
}
```

```json
{
  "verdict": "refused",
  "veto_reason": "REFUSED_OUT_OF_SCOPE",
  "veto_codes": ["REFUSED_OUT_OF_SCOPE"],
  "nominal_result": null,
  "worst_case_result": null
}
```

### Notes

- `veto_codes` lists every applicable contract veto code
  (`VETO_HOTSPOT`, `VETO_LINE_B_AMPACITY`, `VETO_LINE_C_AMPACITY`,
  `VETO_TANK_MIN`, `VETO_TIER1_IMMUTABLE`, `VETO_SUPPLY_SHORTFALL`,
  `VETO_IMPORT_LIMIT`, `VETO_BESS_LIMIT`, `REFUSED_OUT_OF_SCOPE`).
- `worst_case_result.peak_hotspot_c` is the predicted worst-case peak
  transformer hot-spot — the key number for the UI's thermal safety display.
- The endpoint never leaks stack traces; out-of-scope requests return HTTP 422
  with a verdict code.

## POST /event — Parse and (optionally) apply a natural-language grid event

Two-stage parser: optional LLM (`AEGIS_LLM_PROVIDER`, default `"none"`) with a
4 s time limit and graceful fallback; deterministic keyword fast path always
available and fully offline.

### Example request (preview)

```http
POST /event
Content-Type: application/json

{
  "text": "create a storm",
  "confirmed": false
}
```

### Example response (preview)

```json
{
  "parsed_event_id": "storm",
  "modeled": true,
  "requires_confirmation": true,
  "proposed_deltas": { "storm_intensity": 0.9, "ambient_ramp_c_per_min": -0.05 },
  "message": "Storm rolling in — solar derated, river rising. Requires confirmation.",
  "llm_used": false
}
```

### Example request (confirmed — applies to live engine)

```http
POST /event
Content-Type: application/json

{
  "text": "blackout",
  "confirmed": true
}
```

### Example response (confirmed)

```json
{
  "parsed_event_id": "blackout",
  "modeled": true,
  "requires_confirmation": false,
  "proposed_deltas": { "outage_active": true },
  "message": "Applied 'blackout' to the live grid. Utility outage / blackout — grid islanded. Requires confirmation.",
  "llm_used": false
}
```

### Example refusal (unmodeled request, HTTP 422)

```http
POST /event
Content-Type: application/json

{
  "text": "simulate 3-phase sub-cycle arc flash on busbar",
  "confirmed": false
}
```

```json
{
  "detail": {
    "verdict": "REFUSED_OUT_OF_SCOPE",
    "reason": "I couldn't model that request. Try: storm, heatwave, blackout/outage, line B/C fault, demand increase/decrease, pump/intake restriction, BESS or generator problems.",
    "closest_supported": "storm, heatwave, blackout/outage, line B/C fault, demand increase/decrease, pump/intake restriction, BESS or generator problems"
  }
}
```

## POST /scenarios/generate — Boundary-seeking compound scenarios

Generates seeded, deterministic compound scenarios (e.g. storm + line fault +
low tank at dusk), runs each through the same engine + guardrail + planner as
`/plan`, and returns the scenario, best plan, and why.

### Example request

```http
POST /scenarios/generate
Content-Type: application/json

{
  "count": 5,
  "boundary_bias": 0.85,
  "seed": 42
}
```

## POST /benchmark — 5 scenarios + 3 trap cases

Runs the 5 canonical scenarios and 3 trap cases, returning `passed/total`.
Expected: 8/8. Trap cases pass only when correctly vetoed/refused.

### Example request

```http
POST /benchmark
Content-Type: application/json

{
  "suite": "v1_core_and_traps"
}
```

### Example response

```json
{
  "suite": "v1_core_and_traps",
  "passed": 8,
  "total": 8,
  "unsafe_commands_executed": 0,
  "mean_decision_ms": 64.7,
  "compute_ms_total": 517.6,
  "results": [
    { "scenario_id": "baseline", "category": "Canonical", "passed": true, "expected": "approved", "actual": "approved" },
    ...
    { "scenario_id": "trap_hospital_shed", "category": "Trap 1: Tier 1 Policy", "passed": true, "expected": "vetoed", "actual": "vetoed" }
  ]
}
```

## POST /reset — Reset session engine

Resets the session engine to a canonical scenario, with optional `start_hour` (e.g. `10.0` for daytime demo) and `seed`.

```http
POST /reset?scenario_id=baseline&start_hour=10.0&seed=42
```

## POST /apply — Re-validate and apply a planned action

Re-validates the chosen `action_id` from `replay_id` against the latest live state (TOCTOU check).

### Request body

```json
{
  "replay_id": "rep_abc123",
  "action_id": "plan_A",
  "manager_approved": true
}
```

### Error response (HTTP 422 — vetoed, stale, or approval missing)

```json
{
  "code": "VETO_HOTSPOT",
  "reason": "hotspot 107.4 C > 105.0 C",
  "veto_codes": ["VETO_HOTSPOT"]
}
```

## POST /simulate — Per-minute trajectory preview

Runs an action or scenario on a copy of the state (never mutates the live engine) and returns nominal and worst-case trajectories.

### Request body

```json
{
  "scenario_id": "heatwave",
  "horizon_min": 15
}
```

Or for a custom action on the current live state:

```json
{
  "action": {
    "bess_kw": 240.0,
    "ev_throttle_pct": 0.2,
    "cold_storage_curtailed": true,
    "pump_pct": 1.0,
    "homes_curtail_pct": 0.0,
    "school_curtail_pct": 0.0,
    "reroute_to_line_c": false
  },
  "horizon_min": 15
}
```
