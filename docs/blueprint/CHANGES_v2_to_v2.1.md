# AegisGrid Twin Contract v2 -> v2.1: section-wise replacement text

Copy only the sections below into your v2 docx. Change the title line to "v2.1 — VERIFIED". The machine-readable source of truth is `api_contract.json`; run `python validate_contract.py` to re-check everything.

## Change list
1. Heatwave scenario hotspot at t=12 min is 99.2 C everywhere (was 101.6 in the scenario table).
2. `total_demand_kw` is renamed `bus_demand_kw` and defined explicitly.
3. One feeder formula for ALL states, no outage special case.
4. Blackout payload corrected: SoC, fuel, tank (pump paused), feeders.
5. Score is lexicographic by tuple; `score` is display-only. Worked example added.
6. Two new mock payloads so every 3D visual branch can be tested.

---

## SECTION 2 — State Schema

**Replace the table row** `total_demand_kw` with:

| bus_demand_kw | number | kW | 0.0 | 1300.0 | 825.0 | power_tubes |

**Add under the table:** `bus_demand_kw` = demand served from the main bus = sum of consumer kW fields (pump, EV hub, cold storage, clinic/telecom, homes, school), plus `hospital_kw` ONLY while `gen_active == false`. When the hospital is on the generator it is not part of bus demand.

**JSON Schema (MicrogridState):** rename `"total_demand_kw"` to `"bus_demand_kw"` in exactly two places: the `required` list and `properties`. Nothing else changes.

---

## SECTION 3 — Visual Threshold Table

**EV Bay Dimming formula, replace `dimmed_count` with:**
`dimmed_count = Math.max(0, Math.ceil(ev_throttle_pct * 6 - 1e-9));`

**Homes Window Dimming formula, replace `dimmed_houses` with:**
`dimmed_houses = Math.max(0, Math.ceil(homes_curtail_pct * 6 - 1e-9));`

(The 1e-9 guard stops floating-point noise, e.g. 0.5*6, from rounding up one extra step. The step table in 3.1 is unchanged.)

---

## SECTION 5 — Scenario table

**heatwave, Expected Verdict cell, replace `t=12 hotspot=101.6 C` with `t=12 hotspot=99.2 C`.**

**blackout, Expected Verdict cell, replace `gen_fuel_hours=5.4` with `gen_fuel_hours=8.0 at start (burns 1.0 h per sim hour while gen_active)`.**

---

## SECTION 7 — Mock payloads

**(a) Normal** and **(b) Stressed (heatwave plan_E)**: only rename `total_demand_kw` to `bus_demand_kw`. All values stay.

**(c) Outage — replace the whole payload** (title line: `blackout, t=8 min | Hospital transferred to generator | Islanded demand 504.0 kW = Solar 110.0 + BESS 394.0 | feeders read 0.000 / 0.180 pu`):

```json
{
  "scenario_id": "blackout",
  "tile_id": "LIVE",
  "timestamp_sim_min": 8,
  "ambient_c": 35.4,
  "top_oil_c": 62.1,
  "hotspot_c": 74.8,
  "load_pu": 0.0,
  "bus_voltage_pu": 0.985,
  "tank_m": 3.432,
  "tank_min_m": 2.4,
  "tank_max_m": 8.0,
  "pump_pct": 0.0,
  "intake_restricted": false,
  "water_pump_kw": 0.0,
  "ev_raw_kw": 460.0,
  "ev_throttle_pct": 0.6,
  "ev_hub_kw": 184.0,
  "cold_storage_curtailed": true,
  "cold_storage_kw": 60.0,
  "hospital_kw": 150.0,
  "clinic_telecom_kw": 80.0,
  "homes_kw": 150.0,
  "homes_curtail_pct": 0.5,
  "school_kw": 30.0,
  "school_curtail_pct": 0.5,
  "solar_kw": 110.0,
  "bess_kw": 394.0,
  "bess_soc": 0.595,
  "outage_active": true,
  "gen_active": true,
  "gen_kw": 150.0,
  "gen_fuel_hours": 7.867,
  "import_kw": 0.0,
  "line_b_pu": 0.0,
  "line_c_pu": 0.18,
  "line_b_fault": false,
  "aging_factor": 0.07,
  "verdict": "approved",
  "bus_demand_kw": 504.0
}
```

**(d) NEW — Vetoed tile (heatwave plan_B)** — tests crimson glow, pulsing warning ring, Line B overload marker, Line C margin colour:

```json
{
  "scenario_id": "heatwave",
  "tile_id": "plan_B",
  "timestamp_sim_min": 12,
  "ambient_c": 44.8,
  "top_oil_c": 85.6,
  "hotspot_c": 106.8,
  "load_pu": 1.052,
  "bus_voltage_pu": 0.962,
  "tank_m": 6.928,
  "tank_min_m": 2.4,
  "tank_max_m": 8.0,
  "pump_pct": 1.0,
  "intake_restricted": false,
  "water_pump_kw": 35.0,
  "ev_raw_kw": 460.0,
  "ev_throttle_pct": 0.1,
  "ev_hub_kw": 414.0,
  "cold_storage_curtailed": false,
  "cold_storage_kw": 120.0,
  "hospital_kw": 150.0,
  "clinic_telecom_kw": 80.0,
  "homes_kw": 300.0,
  "homes_curtail_pct": 0.0,
  "school_kw": 60.0,
  "school_curtail_pct": 0.0,
  "solar_kw": 80.0,
  "bess_kw": 80.0,
  "bess_soc": 0.803,
  "outage_active": false,
  "gen_active": false,
  "gen_kw": 0.0,
  "gen_fuel_hours": 8.0,
  "import_kw": 999.0,
  "line_b_pu": 1.022,
  "line_c_pu": 0.928,
  "line_b_fault": false,
  "aging_factor": 2.76,
  "verdict": "vetoed",
  "bus_demand_kw": 1159.0
}
```

**(e) NEW — Line B fault, selected plan applied (LIVE)** — tests the fault marker, reroute and curtailed EV bays:

```json
{
  "scenario_id": "line_b_fault",
  "tile_id": "LIVE",
  "timestamp_sim_min": 10,
  "ambient_c": 34.0,
  "top_oil_c": 66.0,
  "hotspot_c": 82.0,
  "load_pu": 0.351,
  "bus_voltage_pu": 0.972,
  "tank_m": 6.44,
  "tank_min_m": 2.4,
  "tank_max_m": 8.0,
  "pump_pct": 1.0,
  "intake_restricted": false,
  "water_pump_kw": 35.0,
  "ev_raw_kw": 420.0,
  "ev_throttle_pct": 0.6,
  "ev_hub_kw": 168.0,
  "cold_storage_curtailed": true,
  "cold_storage_kw": 60.0,
  "hospital_kw": 150.0,
  "clinic_telecom_kw": 80.0,
  "homes_kw": 220.0,
  "homes_curtail_pct": 0.0,
  "school_kw": 60.0,
  "school_curtail_pct": 0.0,
  "solar_kw": 140.0,
  "bess_kw": 300.0,
  "bess_soc": 0.728,
  "outage_active": false,
  "gen_active": false,
  "gen_kw": 0.0,
  "gen_fuel_hours": 8.0,
  "import_kw": 333.0,
  "line_b_pu": 0.0,
  "line_c_pu": 0.959,
  "line_b_fault": true,
  "aging_factor": 0.16,
  "verdict": "approved",
  "bus_demand_kw": 773.0
}
```

---

## SECTION 8.1 — Assumptions (replace / add these rows)

**Replace row "Unified Feeder Loading Formula":**

| Unified Feeder Loading Formula | P_feeder = abs(bus_demand_kw - solar_kw - bess_kw) in ALL operating states. S_feeder = P_feeder / 0.95. S_b_rated = 700 kVA, S_c_rated = 450 kVA, S_c_base = 81 kVA (0.180 pu). Normal: line_b_pu = (0.68*S_feeder)/700, line_c_pu = (0.32*S_feeder + 81)/450. Fault + Reroute: line_b_pu = 0.0, line_c_pu = (S_feeder + 81)/450. import_kw = P_feeder when outage_active == false, and 0 when outage_active == true. | Solar and BESS connect on the town distribution bus downstream of the feeder breakers, so feeders carry only net flow. When islanded, local solar + BESS serve the whole bus demand, net feeder flow is 0: Line B reads 0.000 pu and Line C shows only its 0.180 pu fixed base load. This is also the visual cue that the utility feed is dead. |

**Replace row "Lexicographic Score Formula":**

| Lexicographic Score Formula | rank_key = (round(O1,3), round(O2,3), round(O3,2)); LOWER is better; sort by the TUPLE. score = 1e12*O1 + 1e6*O2 + O3 is DISPLAY ONLY. | O1 = ENS (kWh), O2 = abs(bess_kw)*0.25 (kWh), O3 = worst-case peak_hotspot_c (C). The weighted score is order-preserving on paper but a 64-bit float resolves only about 0.06 at ENS near 300 kWh, so the O3 decimals can be lost. Never sort or compare plans using `score`. |

**Add rows:**

| Bus demand definition | bus_demand_kw excludes hospital_kw while gen_active == true | Keeps power balance import + solar + bess = bus_demand_kw true in every state. |
| Generator fuel | gen_fuel_hours starts at 8.0 in every scenario and falls by dt_h while gen_active == true | Blackout at t=8 min shows 7.867 h. |
| Insulation aging | aging_factor = 2 ** ((hotspot_c - 98.0) / 6.0) (IEC 60076-7 relative aging rate) | Reproduces 0.26 / 1.14 / 0.07 in the original payloads. |
| Tank with pump paused | dh/dt = (pump_pct*0.10 - 0.04)/25.0 m/s, so a paused pump drains 0.0016 m/s | Blackout tank at t=8: 4.2 - 0.768 = 3.432 m. Reaches the 2.4 m minimum about 10.8 min later. |

## SECTION 8.3 — NEW: worked score example (illustrative plans, all approved)

| Plan | ENS (O1) | bess_kw | O2 = 0.25*abs(bess_kw) | Worst-case peak (O3) | rank_key | score (display) |
|---|---|---|---|---|---|---|
| X | 0.000 | 240 | 60.000 | 104.2 | (0.0, 60.0, 104.2) | 60,000,104.2 |
| Y | 0.000 | 100 | 25.000 | 104.9 | (0.0, 25.0, 104.9) | 25,000,104.9 |
| Z | 1.500 | 0 | 0.000 | 100.0 | (1.5, 0.0, 100.0) | 1,500,000,000,100.0 |

Order: Y wins (same ENS as X, less battery use, even though its peak is hotter), X is second, Z loses because it sheds energy. A weighted-sum score that let the hotspot term outweigh ENS would have ranked these differently.

## SECTION 8.2 — add open question 5

**5. Islanded feeder display.** Confirm that Line B / Line C reading 0.000 / 0.180 pu during blackout is the wanted visual.
