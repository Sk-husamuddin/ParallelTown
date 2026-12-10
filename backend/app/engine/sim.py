"""Microgrid simulation engine.

Deterministic Engine that advances one sim-minute at a time and
produces a valid MicrogridState. Pure functions in clock.py,
electrical.py, storage.py, thermal.py do the math; the Engine owns
state and the order of operations (BACKEND_GUIDE.md §2.6).

Thermal state (d_theta_o, d_theta_h) is kept in the Engine, not
recomputed from scratch each step.
"""

import math
import random
from typing import Any

from app.engine import clock, electrical, storage, thermal
from app.guardrail.rules import requires_manager_approval


class Engine:
    """Deterministic microgrid engine.

    Parameters
    ----------
    scenario_id : str
        Scenario identifier (matches contract scenario block).
    params : dict
        Scenario parameter block from contract.api_contract.json
        ``scenarios[].parameters``.
    """

    def __init__(self, scenario_id: str, params: dict, seed: int | None = None):
        self.scenario_id = scenario_id
        self.params = dict(params)
        self._rng = random.Random(seed if seed is not None else 42)

        # --- Clock ---
        self.start_hour = float(params.get("start_hour", 14.0))
        self.timestamp_sim_min = 0
        self.sim_hour = self.start_hour

        # --- Environment ---
        self.ambient_c = float(params.get("ambient_c", 32.0))
        self.ambient_target_c = float(params.get("ambient_target_c", self.ambient_c))
        self.ambient_ramp_c_per_min = float(
            params.get("ambient_ramp_c_per_min", 0.0)
        )
        self.storm_intensity = float(params.get("storm_intensity", 0.0))
        self.storm_target = float(params.get("storm_target", self.storm_intensity))
        # Base scenario storm level — event-triggered storms decay back to this.
        self._base_storm_intensity = float(params.get("storm_intensity", 0.0))
        # Random spontaneous storm configuration.
        # Default chance: 0.2% per sim-minute of a random storm starting
        # (reduced from 1.5% so it doesn't feel like it's always raining at
        # higher sim speeds).
        self._storm_chance_per_min = float(
            params.get("storm_chance_per_min", 0.002)
        )
        self._storm_duration_remaining = 0.0  # sim-minutes left in current random storm

        # --- Scenario flags ---
        self.outage_active = bool(params.get("outage_active", False))
        self.gen_active = bool(params.get("gen_active", False))
        self.line_b_fault = bool(params.get("line_b_fault", False))
        self.line_c_fault = bool(params.get("line_c_fault", False))
        self.intake_restricted = bool(params.get("intake_restricted", False))
        self.pump_available = bool(params.get("pump_available", True))
        self.utility_available = bool(params.get("utility_available", True))
        self.river_inflow_m3s = float(params.get("river_inflow", 0.0))
        
        # Fuel hours from scenario (allows low-fuel start like 3h)
        self.gen_fuel_hours = float(
            params.get("fuel_hours", params.get("gen_fuel_hours", 8.0))
        )
        
        # Ambient override (for heatwave scenario)
        ambient_c_override = params.get("ambient_c_override")
        if ambient_c_override is not None:
            self.ambient_c = float(ambient_c_override)
            self.ambient_target_c = float(ambient_c_override)

        # --- Fixed base consumer loads ---
        self.hospital_kw = 150.0
        self.clinic_telecom_kw = float(params.get("clinic_telecom_kw", 80.0))
        self.base_homes_kw = float(params.get("homes_kw", 220.0))
        self.base_school_kw = float(params.get("school_kw", 60.0))
        self.homes_kw = self.base_homes_kw
        self.school_kw = self.base_school_kw
        self.demand_multiplier = float(params.get("demand_multiplier", 1.0))
        self.demand_multiplier_target = float(
            params.get("demand_multiplier_target", self.demand_multiplier)
        )

        # --- EV (ramps over time) ---
        self.ev_raw_kw = float(params.get("ev_raw_kw", 160.0))
        self.ev_ramp_kw_per_min = float(params.get("ev_ramp_kw_per_min", 0.0))

        # --- Storage / tank / generator ---
        self.bess_soc = float(params.get("bess_soc", 0.8))
        self.tank_m = float(params.get("tank_m", 5.0))
        self.ens_kwh = 0.0  # cumulative energy not served (internal, not in schema)

        # --- Current action (do nothing initially) ---
        self.action: dict[str, Any] = {
            "bess_kw": 0.0,
            "ev_throttle_pct": 0.0,
            "cold_storage_curtailed": False,
            "pump_pct": 0.0 if self.outage_active else 1.0,
            "homes_curtail_pct": 0.0,
            "school_curtail_pct": 0.0,
            "reroute_to_line_c": self.line_b_fault,
        }

        # --- Thermal state (internal, not in schema) ---
        self.d_theta_o = 0.0
        self.d_theta_h = 0.0

        # --- Computed state ---
        self.top_oil_c = 0.0
        self.hotspot_c = 0.0
        self.load_pu = 0.0
        self.bus_voltage_pu = 0.985
        self.tank_min_m = 2.4
        self.tank_max_m = 8.0
        self.pump_pct = self.action["pump_pct"]
        self.water_pump_kw = 0.0
        self.ev_throttle_pct = self.action["ev_throttle_pct"]
        self.ev_hub_kw = self.ev_raw_kw
        self.cold_storage_curtailed = self.action["cold_storage_curtailed"]
        self.cold_storage_kw = 120.0
        self.bus_demand_kw = 0.0
        self.solar_kw = 0.0
        self.bess_kw = self.action["bess_kw"]
        self.import_kw = 0.0
        self.line_b_pu = 0.0
        self.line_c_pu = 0.0
        self.gen_kw = 0.0
        self.aging_factor = 0.0
        self.verdict = "approved"

        # Compute initial electrical state to get initial load_pu for steady-state
        # thermal calibration.
        self._compute_electrical()

        d_theta_o_ss = thermal.steady_top_oil_rise(self.load_pu)
        d_theta_h_ss = thermal.steady_hotspot_gradient(self.load_pu)

        start_hotspot = float(params.get("start_hotspot_c", 85.0))
        total_ss = d_theta_o_ss + d_theta_h_ss
        if total_ss > 0:
            alpha = (start_hotspot - self.ambient_c) / total_ss
        else:
            alpha = 0.0
        self.d_theta_o = alpha * d_theta_o_ss
        self.d_theta_h = alpha * d_theta_h_ss

        self._compute_thermal_and_verdict()

    # ------------------------------------------------------------------
    # Internal state computation
    # ------------------------------------------------------------------

    def _compute_electrical(self) -> None:
        """Compute electrical loads, feeder flows, and load_pu from active action."""
        a = self.action

        self.ev_throttle_pct = min(max(float(a.get("ev_throttle_pct", 0.0)), 0.0), 0.6)
        eff_ev_raw = min(600.0, max(0.0, self.ev_raw_kw * self.demand_multiplier))
        self.ev_hub_kw = eff_ev_raw * (1.0 - self.ev_throttle_pct)

        self.cold_storage_curtailed = bool(a.get("cold_storage_curtailed", False))
        self.cold_storage_kw = 60.0 if self.cold_storage_curtailed else 120.0

        self.pump_pct = min(
            max(float(a.get("pump_pct", 1.0 if not self.outage_active else 0.0)), 0.0),
            1.0,
        )
        self.water_pump_kw = self.pump_pct * 35.0

        homes_curtail = min(max(float(a.get("homes_curtail_pct", 0.0)), 0.0), 0.5)
        school_curtail = min(max(float(a.get("school_curtail_pct", 0.0)), 0.0), 0.5)
        self.homes_kw = min(300.0, self.base_homes_kw * (1.0 - homes_curtail) * self.demand_multiplier)
        self.school_kw = min(60.0, self.base_school_kw * (1.0 - school_curtail) * self.demand_multiplier)

        self.gen_kw = 150.0 if self.gen_active else 0.0

        self.bus_demand_kw = electrical.bus_demand_kw(
            hospital=self.hospital_kw,
            gen_active=self.gen_active,
            clinic=self.clinic_telecom_kw,
            homes=self.homes_kw,
            school=self.school_kw,
            pump=self.water_pump_kw,
            ev_hub=self.ev_hub_kw,
            cold=self.cold_storage_kw,
        )

        self.solar_kw = clock.solar_kw(self.sim_hour, self.storm_intensity)
        self.bess_kw = min(max(float(a.get("bess_kw", 0.0)), -400.0), 400.0)

        p = electrical.feeder_flow_kw(self.bus_demand_kw, self.solar_kw, self.bess_kw)
        self.import_kw = electrical.import_kw(p, self.outage_active, self.utility_available)

        reroute = bool(a.get("reroute_to_line_c", False)) and self.line_b_fault
        self.line_b_pu, self.line_c_pu = electrical.feeders_pu(p, reroute=reroute, line_b_fault=self.line_b_fault, line_c_fault=self.line_c_fault)

        self.load_pu = electrical.load_pu_from_import(self.import_kw)
        self.bus_voltage_pu = max(0.85, min(1.05, 1.0 - 0.02 * self.load_pu))

    def _compute_thermal_and_verdict(self) -> None:
        """Update thermal readouts, aging, and verdict from d_theta state."""
        self.top_oil_c = self.ambient_c + self.d_theta_o
        self.hotspot_c = self.ambient_c + self.d_theta_o + self.d_theta_h
        self.aging_factor = storage.aging_factor(self.hotspot_c)
        self.verdict = "vetoed" if (
            self.hotspot_c > 105.0
            or self.tank_m < self.tank_min_m
            or self.line_b_pu > 1.0
            or self.line_c_pu > 1.0
        ) else "approved"

    def _compute_state(self) -> None:
        """Recompute all derived state fields."""
        self._compute_electrical()
        self._compute_thermal_and_verdict()

    # ------------------------------------------------------------------
    # Step
    # ------------------------------------------------------------------

    def step(self, dt_min: float = 1.0) -> None:
        """Advance the engine by dt_min sim-minutes.

        Order of operations:
        1. advance timestamp_sim_min, then sim_hour
        2. ramp storm_intensity, ambient_c, demand_multiplier, ev_raw_kw
        3. compute electrical loads, feeders, import, load_pu for self.action
        4. step thermal with K = self.load_pu (so actions take effect on step 1)
        5. step tank, BESS SoC, fuel
        6. update thermal readouts, aging, verdict, and clamp to schema bounds
        """
        # 1. Advance clock
        self.timestamp_sim_min += dt_min
        self.sim_hour = clock.sim_hour(self.start_hour, int(self.timestamp_sim_min))

        # 2. Update environment ramps smoothly
        storm_diff = self.storm_target - self.storm_intensity
        storm_step = 0.05 * dt_min
        if abs(storm_diff) <= storm_step:
            self.storm_intensity = self.storm_target
        else:
            self.storm_intensity += math.copysign(storm_step, storm_diff)

        # Random spontaneous storms: if no active storm and no duration remaining,
        # roll a per-minute chance to start one.
        no_active_storm = (
            abs(self.storm_target - self._base_storm_intensity) < 1e-6
            and abs(self.storm_intensity - self._base_storm_intensity) < 1e-6
            and self._storm_duration_remaining <= 0
        )
        if no_active_storm and self._rng.random() < self._storm_chance_per_min * dt_min:
            self.storm_target = round(self._rng.uniform(0.3, 0.8), 2)
            self._storm_duration_remaining = round(
                self._rng.uniform(300.0, 480.0), 1
            )

        # Count down random storm duration; when it expires, let storm_target decay.
        if self._storm_duration_remaining > 0:
            self._storm_duration_remaining = max(
                0.0, self._storm_duration_remaining - dt_min
            )
            if self._storm_duration_remaining <= 0:
                self.storm_target = self._base_storm_intensity

        # Event-triggered storms decay back to the scenario's base storm level
        # so rain is temporary rather than permanent.  Scenario-defined storms
        # (e.g. scenario_id "storm" with storm_intensity 0.9) are unaffected
        # because storm_target == _base_storm_intensity.
        if (
            self.storm_target > self._base_storm_intensity
            and self._storm_duration_remaining <= 0
        ):
            decay_step = 0.01 * dt_min
            self.storm_target = max(
                self._base_storm_intensity, self.storm_target - decay_step
            )

        amb_diff = self.ambient_target_c - self.ambient_c
        if abs(amb_diff) > 1e-6:
            amb_step = 1.2 * dt_min
            if abs(amb_diff) <= amb_step:
                self.ambient_c = self.ambient_target_c
            else:
                self.ambient_c += math.copysign(amb_step, amb_diff)
        else:
            self.ambient_c += self.ambient_ramp_c_per_min * dt_min
        self.ambient_c = min(max(self.ambient_c, 15.0), 52.0)

        dm_diff = self.demand_multiplier_target - self.demand_multiplier
        if abs(dm_diff) > 1e-6:
            dm_step = 0.05 * dt_min
            if abs(dm_diff) <= dm_step:
                self.demand_multiplier = self.demand_multiplier_target
            else:
                self.demand_multiplier += math.copysign(dm_step, dm_diff)

        if self.ev_ramp_kw_per_min != 0.0:
            self.ev_raw_kw = min(
                600.0, max(0.0, self.ev_raw_kw + self.ev_ramp_kw_per_min * dt_min)
            )

        # 3. Compute electrical flow & load_pu for the active action FIRST
        self._compute_electrical()

        # 4. Step thermal using this step's load_pu
        self.d_theta_o, self.d_theta_h = thermal.step_thermal(
            self.d_theta_o, self.d_theta_h, self.load_pu, dt_min
        )

        # 5. Tank, SoC, fuel
        dt_s = dt_min * 60.0
        dt_h = dt_min / 60.0
        # Pump only adds water if available; river inflow always adds
        effective_pump_pct = self.pump_pct * (0.5 if self.intake_restricted else 1.0) if self.pump_available else 0.0
        self.tank_m = storage.step_tank(
            self.tank_m, effective_pump_pct, dt_s, max_m=self.tank_max_m
        )
        # Add river inflow (m3/s * dt_s / area = m)
        self.tank_m = min(self.tank_m + self.river_inflow_m3s * dt_s / 25.0, self.tank_max_m)
        self.bess_soc = min(
            max(storage.step_soc(self.bess_soc, self.bess_kw, dt_h), 0.15), 0.95
        )
        if self.gen_active:
            self.gen_fuel_hours = max(
                0.0, storage.step_fuel(self.gen_fuel_hours, True, dt_h)
            )

        # 6. Update thermal outputs, aging, verdict, and clamp schema bounds
        self._compute_thermal_and_verdict()
        self._clamp_contract_bounds()

        # Track ENS: excess import above scenario limit is unserved load
        import_limit = float(self.params.get("import_limit_kw", 1000.0))
        if not self.outage_active and self.import_kw > import_limit:
            self.ens_kwh += (self.import_kw - import_limit) * dt_min / 60.0

    def _clamp_contract_bounds(self) -> None:
        """Clamp every physical state variable to its contract schema bounds."""
        self.ambient_c = min(max(self.ambient_c, 15.0), 52.0)
        self.top_oil_c = min(max(self.top_oil_c, 25.0), 105.0)
        self.hotspot_c = min(max(self.hotspot_c, 30.0), 130.0)
        self.load_pu = min(max(self.load_pu, 0.0), 1.5)
        self.bus_voltage_pu = min(max(self.bus_voltage_pu, 0.85), 1.05)
        self.tank_m = min(max(self.tank_m, 0.0), self.tank_max_m)
        self.pump_pct = min(max(self.pump_pct, 0.0), 1.0)
        self.ev_raw_kw = min(max(self.ev_raw_kw, 0.0), 600.0)
        self.ev_throttle_pct = min(max(self.ev_throttle_pct, 0.0), 0.6)
        self.ev_hub_kw = min(max(self.ev_hub_kw, 0.0), 600.0)
        self.cold_storage_kw = min(max(self.cold_storage_kw, 60.0), 120.0)
        self.clinic_telecom_kw = min(max(self.clinic_telecom_kw, 0.0), 80.0)
        self.homes_kw = min(max(self.homes_kw, 0.0), 300.0)
        self.homes_curtail_pct = min(
            max(float(self.action.get("homes_curtail_pct", 0.0)), 0.0), 0.5
        )
        self.action["homes_curtail_pct"] = self.homes_curtail_pct
        self.school_kw = min(max(self.school_kw, 0.0), 60.0)
        self.school_curtail_pct = min(
            max(float(self.action.get("school_curtail_pct", 0.0)), 0.0), 0.5
        )
        self.action["school_curtail_pct"] = self.school_curtail_pct
        self.bus_demand_kw = min(max(self.bus_demand_kw, 0.0), 1300.0)
        self.solar_kw = min(max(self.solar_kw, 0.0), 300.0)
        self.bess_kw = min(max(self.bess_kw, -400.0), 400.0)
        self.import_kw = min(max(self.import_kw, 0.0), 1000.0)
        self.line_b_pu = min(max(self.line_b_pu, 0.0), 1.5)
        self.line_c_pu = min(max(self.line_c_pu, 0.0), 3.0)
        self.gen_kw = min(max(self.gen_kw, 0.0), 200.0)
        self.gen_fuel_hours = min(max(self.gen_fuel_hours, 0.0), 24.0)
        self.aging_factor = min(max(self.aging_factor, 0.01), 50.0)
        self.storm_intensity = min(max(self.storm_intensity, 0.0), 1.0)

    # ------------------------------------------------------------------
    # Action & Event Ramps
    # ------------------------------------------------------------------

    def apply_action(self, action: dict[str, Any]) -> None:
        """Set the active action and update electrical readout immediately."""
        self.action = dict(action)
        self._compute_state()

    def set_storm_target(self, target: float) -> None:
        """Set the storm intensity target (used by /event)."""
        self.storm_target = max(0.0, min(1.0, target))

    def set_ambient_target(self, target_c: float) -> None:
        """Set the ambient temperature target (ramps smoothly toward target)."""
        self.ambient_target_c = min(max(float(target_c), 15.0), 52.0)

    def set_ambient_ramp(self, ramp_c_per_min: float) -> None:
        """Set the ambient temperature ramp (used by /event)."""
        self.ambient_ramp_c_per_min = ramp_c_per_min

    def set_demand_multiplier_target(self, mult: float) -> None:
        """Set the demand multiplier target (ramps smoothly)."""
        self.demand_multiplier_target = max(0.25, min(2.5, float(mult)))

    # ------------------------------------------------------------------
    # Snapshot
    # ------------------------------------------------------------------

    def snapshot_fast(self) -> dict[str, Any]:
        """Lightweight trajectory snapshot omitting guardrails and unchanged fields."""
        act = self.action
        return {
            "timestamp_sim_min": int(self.timestamp_sim_min),
            "hotspot_c": round(self.hotspot_c, 4),
            "load_pu": round(self.load_pu, 6),
            "bus_voltage_pu": round(self.bus_voltage_pu, 4),
            "tank_m": round(self.tank_m, 4),
            "import_kw": round(min(self.import_kw, 1000.0), 4),
            "line_b_pu": round(self.line_b_pu, 6),
            "line_c_pu": round(self.line_c_pu, 6),
            "ev_throttle_pct": round(self.ev_throttle_pct, 4),
            "ev_hub_kw": round(self.ev_hub_kw, 4),
            "cold_storage_kw": self.cold_storage_kw,
            "homes_kw": round(self.homes_kw, 4),
            "homes_curtail_pct": round(act.get("homes_curtail_pct", 0.0), 4),
            "school_kw": round(self.school_kw, 4),
            "school_curtail_pct": round(act.get("school_curtail_pct", 0.0), 4),
        }

    def snapshot(self, include_guardrails: bool = True) -> dict[str, Any]:
        """Return current state as a dict matching MicrogridState schema."""
        snap = {
            "scenario_id": self.scenario_id,
            "tile_id": "LIVE",
            "timestamp_sim_min": int(self.timestamp_sim_min),
            "ambient_c": round(self.ambient_c, 4),
            "top_oil_c": round(self.top_oil_c, 4),
            "hotspot_c": round(self.hotspot_c, 4),
            "load_pu": round(self.load_pu, 6),
            "bus_voltage_pu": round(self.bus_voltage_pu, 4),
            "tank_m": round(self.tank_m, 4),
            "tank_min_m": self.tank_min_m,
            "tank_max_m": self.tank_max_m,
            "pump_pct": round(self.pump_pct, 4),
            "intake_restricted": self.intake_restricted,
            "water_pump_kw": round(self.water_pump_kw, 4),
            "ev_raw_kw": round(self.ev_raw_kw, 4),
            "ev_throttle_pct": round(self.ev_throttle_pct, 4),
            "ev_hub_kw": round(self.ev_hub_kw, 4),
            "cold_storage_curtailed": self.cold_storage_curtailed,
            "cold_storage_kw": self.cold_storage_kw,
            "hospital_kw": self.hospital_kw,
            "clinic_telecom_kw": self.clinic_telecom_kw,
            "homes_kw": round(self.homes_kw, 4),
            "homes_curtail_pct": round(self.action.get("homes_curtail_pct", 0.0), 4),
            "school_kw": round(self.school_kw, 4),
            "school_curtail_pct": round(self.action.get("school_curtail_pct", 0.0), 4),
            "bus_demand_kw": round(self.bus_demand_kw, 4),
            "solar_kw": round(self.solar_kw, 4),
            "bess_kw": round(self.bess_kw, 4),
            "bess_soc": round(self.bess_soc, 6),
            "outage_active": self.outage_active,
            "gen_active": self.gen_active,
            "gen_kw": self.gen_kw,
            "gen_fuel_hours": round(self.gen_fuel_hours, 4),
            "import_kw": round(min(self.import_kw, 1000.0), 4),
            "line_b_pu": round(self.line_b_pu, 6),
            "line_c_pu": round(self.line_c_pu, 6),
            "line_b_fault": self.line_b_fault,
            "aging_factor": round(self.aging_factor, 6),
            "verdict": self.verdict,
            "sim_hour": round(self.sim_hour, 6),
            "storm_intensity": round(self.storm_intensity, 4),
        }
        if include_guardrails:
            snap["guardrails"] = self._compute_guardrails()
        return snap

    def requires_manager_approval(self) -> bool:
        """Whether the current action needs manager approval."""
        return requires_manager_approval(self.action, self.outage_active)

    def _compute_guardrails(self) -> list[dict[str, Any]]:
        """Compute guardrail status for all 9 monitored limits.
        
        Uses the same thresholds as the guardrail module (rules.py) for breach,
        and visual_thresholds for warn band (typically 90% of limit).
        """
        guardrails = []
        
        # GR_HOTSPOT: transformer hot-spot (limit 105 C, warn at 95 C)
        hotspot_margin = 105.0 - self.hotspot_c
        if self.hotspot_c > 105.0:
            status = "breach"
        elif self.hotspot_c > 95.0:
            status = "warn"
        else:
            status = "ok"
        guardrails.append({
            "id": "GR_HOTSPOT",
            "label": "Transformer Hot-Spot",
            "value": round(self.hotspot_c, 1),
            "limit": 105.0,
            "margin": round(hotspot_margin, 1),
            "status": status
        })
        
        # GR_LINE_B: Line B loading (limit 1.0 pu, warn at 0.9 pu)
        line_b_margin = 1.0 - self.line_b_pu
        if self.line_b_pu > 1.0:
            status = "breach"
        elif self.line_b_pu > 0.9:
            status = "warn"
        else:
            status = "ok"
        guardrails.append({
            "id": "GR_LINE_B",
            "label": "Line B Loading",
            "value": round(self.line_b_pu, 3),
            "limit": 1.0,
            "margin": round(line_b_margin, 3),
            "status": status
        })
        
        # GR_LINE_C: Line C loading (limit 1.0 pu, warn at 0.9 pu)
        line_c_margin = 1.0 - self.line_c_pu
        if self.line_c_pu > 1.0:
            status = "breach"
        elif self.line_c_pu > 0.9:
            status = "warn"
        else:
            status = "ok"
        guardrails.append({
            "id": "GR_LINE_C",
            "label": "Line C Loading",
            "value": round(self.line_c_pu, 3),
            "limit": 1.0,
            "margin": round(line_c_margin, 3),
            "status": status
        })
        
        # GR_TANK: Tank level (limit 2.4 m, warn at 3.0 m)
        tank_margin = self.tank_m - 2.4
        if self.tank_m < 2.4:
            status = "breach"
        elif self.tank_m < 3.0:
            status = "warn"
        else:
            status = "ok"
        guardrails.append({
            "id": "GR_TANK",
            "label": "Water Tank Level",
            "value": round(self.tank_m, 2),
            "limit": 2.4,
            "margin": round(tank_margin, 2),
            "status": status
        })
        
        # GR_BESS_SOC: BESS State of Charge (limit 0.15, warn at 0.25)
        bess_soc_margin = self.bess_soc - 0.15
        if self.bess_soc < 0.15:
            status = "breach"
        elif self.bess_soc < 0.25:
            status = "warn"
        else:
            status = "ok"
        guardrails.append({
            "id": "GR_BESS_SOC",
            "label": "BESS State of Charge",
            "value": round(self.bess_soc, 3),
            "limit": 0.15,
            "margin": round(bess_soc_margin, 3),
            "status": status
        })
        
        # GR_BESS_POWER: BESS Power (limit ±400 kW, warn at ±350 kW)
        bess_power_abs = abs(self.bess_kw)
        bess_power_margin = 400.0 - bess_power_abs
        if bess_power_abs > 400.0:
            status = "breach"
        elif bess_power_abs > 350.0:
            status = "warn"
        else:
            status = "ok"
        guardrails.append({
            "id": "GR_BESS_POWER",
            "label": "BESS Power",
            "value": round(self.bess_kw, 1),
            "limit": 400.0,
            "margin": round(bess_power_margin, 1),
            "status": status
        })
        
        # GR_IMPORT: Utility Import (limit = scenario import_limit_kw, warn at 90%)
        import_limit = float(self.params.get("import_limit_kw", 1000.0))
        import_margin = import_limit - self.import_kw
        if self.import_kw > import_limit:
            status = "breach"
        elif self.import_kw > import_limit * 0.9:
            status = "warn"
        else:
            status = "ok"
        guardrails.append({
            "id": "GR_IMPORT",
            "label": "Utility Import",
            "value": round(self.import_kw, 1),
            "limit": round(import_limit, 1),
            "margin": round(import_margin, 1),
            "status": status
        })
        
        # GR_FUEL: Generator Fuel Hours (limit 0 h, warn at 2 h)
        fuel_margin = self.gen_fuel_hours
        if self.gen_fuel_hours <= 0.0:
            status = "breach"
        elif self.gen_fuel_hours < 2.0:
            status = "warn"
        else:
            status = "ok"
        guardrails.append({
            "id": "GR_FUEL",
            "label": "Generator Fuel Hours",
            "value": round(self.gen_fuel_hours, 1),
            "limit": 0.0,
            "margin": round(fuel_margin, 1),
            "status": status
        })
        
        # GR_VOLTAGE: Bus Voltage (limit 0.85-1.05 pu, warn at 0.90/1.00 pu)
        voltage_low_margin = self.bus_voltage_pu - 0.85
        voltage_high_margin = 1.05 - self.bus_voltage_pu
        voltage_margin = min(voltage_low_margin, voltage_high_margin)
        if self.bus_voltage_pu < 0.85 or self.bus_voltage_pu > 1.05:
            status = "breach"
        elif self.bus_voltage_pu < 0.90 or self.bus_voltage_pu > 1.00:
            status = "warn"
        else:
            status = "ok"
        guardrails.append({
            "id": "GR_VOLTAGE",
            "label": "Bus Voltage",
            "value": round(self.bus_voltage_pu, 3),
            "limit": 1.05,
            "margin": round(voltage_margin, 3),
            "status": status
        })
        
        return guardrails
