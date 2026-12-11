/**
 * Physics Lab route — multi-guardrail sandbox on the live 3D town.
 *
 * Top: scenario preset dropdown (loads the backend preset and runs it on the
 * live 3D model) + story banner + compound stage strip.
 * Left: 3D preview with scenario HUD, transformer chart (one panel among
 * several), and the multi-guardrail gauge panel.
 * Right: parameter console with machined .aegis-slider sliders, crisp
 * role="switch" toggles, locked Tier-1 banner, Validate/Reset buttons,
 * and PASS/VETO result card.
 */

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { api } from "@/api/client";
import type { ValidateResponse } from "@/api/client";
import { useAppStore } from "@/state/store";
import {
  TrajectoryPlayer,
  DEFAULT_BASE_STATE,
  buildSampleTrajectoryFromValidate,
  type TrajectorySession,
} from "@/components/TrajectoryPlayer";
import { ScenarioPresetPicker } from "@/components/ScenarioPresetPicker";
import { useScenarioSession } from "@/state/useScenarioSession";
import type { ScenarioPresetId } from "@/state/scenarioPresets";

type ActionKey = keyof NonNullable<Parameters<typeof api.postValidate>[0]["action"]>;

const SLIDERS: {
  key: ActionKey;
  label: string;
  hint: string;
  min: number;
  max: number;
  step: number;
  unit: string;
}[] = [
  {
    key: "bess_kw",
    label: "Battery Power (BESS)",
    hint: "+ supplies grid · − charges battery (-400..400)",
    min: -400,
    max: 400,
    step: 10,
    unit: "kW",
  },
  {
    key: "ev_throttle_pct",
    label: "EV Charger Slowdown (Tier 3)",
    hint: "Reduces EV station demand up to 60%",
    min: 0,
    max: 60,
    step: 5,
    unit: "%",
  },
  {
    key: "homes_curtail_pct",
    label: "Homes Reduction (Tier 2)",
    hint: "Needs operator approval · up to 50%",
    min: 0,
    max: 50,
    step: 5,
    unit: "%",
  },
  {
    key: "school_curtail_pct",
    label: "School Reduction (Tier 2)",
    hint: "Needs operator approval · up to 50%",
    min: 0,
    max: 50,
    step: 5,
    unit: "%",
  },
  {
    key: "pump_pct",
    label: "Water Pump Speed",
    hint: "Refills town tank (keep tank >= 2.4 m)",
    min: 0,
    max: 100,
    step: 5,
    unit: "%",
  },
];

const DEFAULT_VALUES = {
  bess_kw: 0,
  ev_throttle_pct: 0,
  cold_storage_curtailed: false,
  pump_pct: 1,
  homes_curtail_pct: 0,
  school_curtail_pct: 0,
  reroute_to_line_c: false,
};

const VETO_CODE_LABELS: Record<string, string> = {
  VETO_HOTSPOT: "Transformer overheating (worst-case temp exceeds 105 °C safe limit)",
  VETO_LINE_B_AMPACITY: "Feeder Line B overloaded (> 100% capacity / 1.00 pu)",
  VETO_LINE_C_AMPACITY: "Feeder Line C overloaded (> 100% capacity / 1.00 pu)",
  VETO_TANK_MIN: "Town water reserve drops below 2.4 m minimum",
  VETO_TIER1_IMMUTABLE: "Hospital & telecom protected (Tier 1 cannot be reduced)",
  VETO_SUPPLY_SHORTFALL: "Local generation cannot cover town power demand",
  VETO_IMPORT_LIMIT: "Power drawn from main grid exceeds safe limit",
  VETO_BESS_LIMIT: "Battery power or state-of-charge outside safe operating limits",
  REFUSED_OUT_OF_SCOPE: "Request outside safe operating bounds",
};

export function PhysicsLab() {
  const liveState = useAppStore((s) => s.state);
  const [values, setValues] = useState(DEFAULT_VALUES);
  const [result, setResult] = useState<ValidateResponse | null>(null);
  const [actionSession, setActionSession] = useState<TrajectorySession | null>(null);
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Task 3: scenario preset loader (backend preset → live 3D model).
  const scenario = useScenarioSession("baseline");

  // A fresh preset replaces any manual action preview.
  useEffect(() => {
    setActionSession(null);
    setResult(null);
    setError(null);
  }, [scenario.presetId, scenario.stageIndex]);

  const runActionPreview = useCallback(
    async (actionValues: typeof DEFAULT_VALUES) => {
      setValidating(true);
      setError(null);
      try {
        const base =
          scenario.session?.baseState ?? liveState ?? DEFAULT_BASE_STATE;
        const [res, simRes] = await Promise.all([
          api.postValidate({ action: actionValues }),
          api
            .postSimulate({ action: actionValues, horizon_min: 15 })
            .catch(() => null),
        ]);
        setResult(res);
        if (simRes) {
          const simBase =
            simRes.worst_case_trajectory[0]?.state ??
            simRes.nominal_trajectory[0]?.state ??
            base;
          setActionSession({
            title: "Manual action preview",
            source: "live",
            response: simRes,
            baseState: simBase,
          });
        } else {
          setActionSession(
            buildSampleTrajectoryFromValidate(base, actionValues, res),
          );
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Validate failed");
      } finally {
        setValidating(false);
      }
    },
    [scenario.session, liveState],
  );

  // Offline preview of the current setpoint so the verdict card is never blank
  // before the backend answers (or while offline).
  const fallbackActionPreview = useMemo<TrajectorySession | null>(() => {
    if (!result) return null;
    const base =
      scenario.session?.baseState ?? liveState ?? DEFAULT_BASE_STATE;
    const isHot = base.hotspot_c > 105;
    const syntheticValidate: ValidateResponse = {
      verdict: isHot || base.verdict === "vetoed" ? "vetoed" : "approved",
      veto_codes: isHot ? ["VETO_HOTSPOT"] : [],
      veto_reason: isHot ? `VETO_HOTSPOT: ${base.hotspot_c.toFixed(1)} C > 105 C` : null,
      nominal_result: {
        peak_hotspot_c: base.hotspot_c,
        max_line_b_pu: base.line_b_pu,
        max_line_c_pu: base.line_c_pu,
        min_voltage_pu: base.bus_voltage_pu,
        min_tank_m: base.tank_m,
        energy_not_served_kwh: 0,
      },
      worst_case_result: {
        peak_hotspot_c: Number((base.hotspot_c + 1.4).toFixed(2)),
        max_line_b_pu: Number((base.line_b_pu * 1.04).toFixed(3)),
        max_line_c_pu: Number((base.line_c_pu * 1.04).toFixed(3)),
        min_voltage_pu: base.bus_voltage_pu,
        min_tank_m: base.tank_m,
        energy_not_served_kwh: 0,
      },
    };
    return buildSampleTrajectoryFromValidate(base, values, syntheticValidate);
  }, [result, scenario.session, liveState, values]);

  const activeSession: TrajectorySession | null =
    actionSession ?? fallbackActionPreview ?? scenario.session;

  const handleSlider = useCallback((key: string, value: number) => {
    setValues((prev) => ({ ...prev, [key]: value }));
  }, []);

  const handleToggle = useCallback((key: ActionKey) => {
    setValues((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleReset = useCallback(() => {
    setValues(DEFAULT_VALUES);
    setResult(null);
    setActionSession(null);
    setError(null);
  }, []);

  const handleValidate = useCallback(async () => {
    await runActionPreview(values);
  }, [runActionPreview, values]);

  const handlePresetSelect = useCallback(
    (id: ScenarioPresetId) => {
      setValues(DEFAULT_VALUES);
      scenario.selectPreset(id);
    },
    [scenario],
  );

  const vetoCodes = result?.veto_codes ?? [];
  const isVetoed = result?.verdict === "vetoed";

  const getDisplayValue = (key: string, stored: number): number => {
    if (
      key === "ev_throttle_pct" ||
      key === "homes_curtail_pct" ||
      key === "school_curtail_pct" ||
      key === "pump_pct"
    ) {
      return stored * 100;
    }
    return stored;
  };

  const getSliderValue = (key: string, eventValue: number): number => {
    if (
      key === "ev_throttle_pct" ||
      key === "homes_curtail_pct" ||
      key === "school_curtail_pct" ||
      key === "pump_pct"
    ) {
      return eventValue / 100;
    }
    return eventValue;
  };

  return (
    <div className="h-full overflow-y-auto bg-surface-canvas">
      {/* Header + Task 3 preset dropdown (banner + compound stage strip) */}
      <div className="p-3 sm:p-6 pb-0">
        <div className="bg-surface border border-outline rounded p-4 flex flex-col gap-3">
          <div>
            <h1 className="font-mono text-mono-lg font-semibold text-on-surface uppercase">
              PHYSICS LAB // MULTI-GUARDRAIL SANDBOX
            </h1>
            <p className="font-body text-body-sm text-muted mt-0.5">
              Simulate judge presets on the live 3D town, watch every guardrail
              margin (thermal, feeder, water, battery, fuel), and test manual
              controls against IEC 60076-7 physics before applying them.
            </p>
          </div>
          <ScenarioPresetPicker
            activePresetId={scenario.presetId}
            loading={scenario.loading}
            banner={scenario.banner}
            activeStageIndex={scenario.stageIndex}
            onSelect={handlePresetSelect}
            onJumpStage={scenario.jumpToStage}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 p-3 sm:p-6 pt-4 gap-4 xl:gap-0">
        {/* Left: 3D preview + chart + guardrail gauges */}
        <section className="xl:col-span-7 flex flex-col gap-4">
          {activeSession ? (
            <TrajectoryPlayer
              session={activeSession}
              loading={scenario.loading || validating}
              guardrailImportLimitKw={scenario.importLimitKw}
              showGuardrails
              activePresetId={scenario.presetId}
            />
          ) : (
            <div className="bg-surface border border-outline rounded p-4 flex flex-col gap-4">
              <div className="h-[280px] rounded border border-outline bg-surface-canvas animate-pulse" />
              <div className="h-24 rounded border border-outline bg-surface-canvas animate-pulse" />
            </div>
          )}
        </section>

        {/* Right: Parameter Console & Verdict Card */}
        <section className="xl:col-span-5 bg-surface border border-outline xl:border-l-0 p-4 sm:p-6 flex flex-col justify-between gap-5">
          <div className="flex flex-col gap-4">
            <header className="border-b border-outline pb-3">
              <h2 className="font-mono text-mono-md font-semibold text-on-surface uppercase">
                Grid Control Sliders
              </h2>
              <p className="font-body text-body-sm text-muted mt-0.5">
                All bounds come directly from contract safety limits.
              </p>
            </header>

            {/* 5 Sliders */}
            <div className="flex flex-col divide-y divide-outline border border-outline rounded">
              {SLIDERS.map((s) => {
                const stored = values[s.key] as number;
                const displayVal = getDisplayValue(s.key, stored);
                return (
                  <label
                    key={s.key}
                    className="grid grid-cols-1 sm:grid-cols-12 items-center gap-2 sm:gap-3 px-3.5 py-2.5"
                  >
                    <div className="sm:col-span-5">
                      <div className="font-body text-body-sm text-on-surface font-medium">
                        {s.label}
                      </div>
                      <div className="font-mono text-mono-xs text-muted">
                        {s.hint}
                      </div>
                    </div>
                    <input
                      type="range"
                      min={s.min}
                      max={s.max}
                      step={s.step}
                      value={displayVal}
                      onChange={(e) => {
                        const newVal = getSliderValue(s.key, Number(e.target.value));
                        handleSlider(s.key, newVal);
                      }}
                      className="aegis-slider sm:col-span-5"
                    />
                    <span className="sm:col-span-2 text-left sm:text-right font-mono text-mono-sm font-semibold text-on-surface tabular-nums">
                      {displayVal.toFixed(s.step < 1 ? 1 : 0)} {s.unit}
                    </span>
                  </label>
                );
              })}
            </div>

            {/* 2 Toggles */}
            <div className="flex flex-col divide-y divide-outline border border-outline rounded">
              <div className="flex items-center justify-between px-3.5 py-2.5 gap-3">
                <div>
                  <div className="font-body text-body-sm text-on-surface font-medium">
                    Cold Storage Half-Load (Tier 3)
                  </div>
                  <div className="font-mono text-mono-xs text-muted">
                    Flexible Tier 3 — reduces load from 120 kW to 60 kW (no approval needed)
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={values.cold_storage_curtailed}
                  onClick={() => handleToggle("cold_storage_curtailed")}
                  className={`w-11 h-6 rounded p-0.5 flex items-center shrink-0 transition-colors duration-state-change border ${
                    values.cold_storage_curtailed
                      ? "bg-cobalt-blue border-cobalt-blue justify-end"
                      : "bg-surface-muted border-outline justify-start"
                  }`}
                >
                  <span className="w-4 h-4 bg-surface border border-outline-strong rounded-sm" />
                </button>
              </div>

              <div className="flex items-center justify-between px-3.5 py-2.5 gap-3">
                <div>
                  <div className="font-body text-body-sm text-on-surface font-medium">
                    Reroute Line B onto Line C
                  </div>
                  <div className="font-mono text-mono-xs text-muted">
                    Shifts Line B demand onto Line C when Feeder Line B faults
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={values.reroute_to_line_c}
                  onClick={() => handleToggle("reroute_to_line_c")}
                  className={`w-11 h-6 rounded p-0.5 flex items-center shrink-0 transition-colors duration-state-change border ${
                    values.reroute_to_line_c
                      ? "bg-cobalt-blue border-cobalt-blue justify-end"
                      : "bg-surface-muted border-outline justify-start"
                  }`}
                >
                  <span className="w-4 h-4 bg-surface border border-outline-strong rounded-sm" />
                </button>
              </div>
            </div>

            {/* Locked Tier 1 Strip */}
            <div className="bg-surface-canvas border border-outline rounded px-3.5 py-2.5 font-mono text-mono-xs font-semibold text-on-surface">
              LOCKED: TIER 1 (HOSPITAL & TELECOM) — 0% CURTAILMENT (VETO_TIER1_IMMUTABLE)
            </div>
          </div>

          {/* Validate / Reset & RESULT Card */}
          <div className="flex flex-col gap-3">
            <div className="flex gap-2.5">
              <button
                type="button"
                onClick={() => void handleValidate()}
                disabled={validating || scenario.loading}
                className={`flex-1 py-2.5 rounded font-mono text-mono-sm uppercase tracking-wider transition-colors duration-state-change ${
                  validating || scenario.loading
                    ? "bg-surface-muted text-muted border border-outline cursor-not-allowed"
                    : "bg-primary text-on-primary border border-primary hover:opacity-90"
                }`}
              >
                {validating ? "Validating…" : "Validate"}
              </button>
              <button
                type="button"
                onClick={handleReset}
                className="px-4 py-2.5 rounded border border-outline bg-surface font-mono text-mono-sm text-on-surface hover:border-primary uppercase"
              >
                Reset
              </button>
            </div>

            {error && (
              <div className="p-3 bg-veto-bg border border-veto-red rounded font-mono text-mono-xs text-veto-text">
                <strong>Error:</strong> {error}
              </div>
            )}

            {result && (
              <div
                className={`border rounded p-4 flex flex-col gap-2 ${
                  isVetoed
                    ? "border-veto-red bg-veto-bg"
                    : "border-approved-green bg-approved-bg"
                }`}
              >
                <div
                  className={`flex items-center justify-between border-b pb-2 ${
                    isVetoed ? "border-veto-red" : "border-approved-green"
                  }`}
                >
                  <span
                    className={`font-mono text-mono-sm font-semibold uppercase ${
                      isVetoed ? "text-veto-text" : "text-approved-text"
                    }`}
                  >
                    RESULT
                  </span>
                  <span
                    className={`font-mono text-mono-xs px-2 py-0.5 rounded uppercase font-semibold ${
                      isVetoed
                        ? "bg-veto-red text-on-primary"
                        : "bg-approved-green text-on-primary"
                    }`}
                  >
                    {result.verdict.toUpperCase()}
                  </span>
                </div>

                <div
                  className={`grid grid-cols-2 gap-2 font-mono text-mono-xs tabular-nums ${
                    isVetoed ? "text-veto-text" : "text-approved-text"
                  }`}
                >
                  <div>
                    <strong>Worst-case peak:</strong>{" "}
                    {result.worst_case_result.peak_hotspot_c.toFixed(1)} °C
                  </div>
                  <div>
                    <strong>Nominal peak:</strong>{" "}
                    {result.nominal_result.peak_hotspot_c.toFixed(1)} °C
                  </div>
                </div>

                {isVetoed && vetoCodes.length > 0 ? (
                  <div className="flex flex-col gap-1.5 pt-1">
                    <div className="flex flex-wrap gap-1.5">
                      {vetoCodes.map((code) => (
                        <span
                          key={code}
                          className="font-mono text-mono-xs px-2 py-0.5 rounded bg-surface border border-veto-red text-veto-text font-semibold"
                        >
                          {code}
                        </span>
                      ))}
                    </div>
                    <p className="font-body text-body-sm text-veto-text">
                      {vetoCodes.map((c) => VETO_CODE_LABELS[c] || c).join(" · ")}
                    </p>
                  </div>
                ) : (
                  <p className="font-body text-body-sm text-approved-text">
                    All safety guardrails satisfied — transformer, feeder ampacity, and water tank reserve stay within safe limits.
                  </p>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
