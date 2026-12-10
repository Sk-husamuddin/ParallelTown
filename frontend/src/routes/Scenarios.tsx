/**
 * Scenarios & Benchmark route — matches Stitch 08_scenarios_benchmark.
 *
 * 5 operational scenarios + 3 adversarial safety stress tests (traps),
 * 8/8 benchmark runner, compound scenario generator, and live 3D TrajectoryPlayer.
 */

import { useState, useCallback, useEffect } from "react";
import { api } from "@/api/client";
import type {
  BenchmarkResponse,
  ScenarioGeneratedPlan,
  SimulateRequest,
} from "@/api/client";
import type { PlanTimelineEntry } from "@/models/contract";
import {
  TrajectoryPlayer,
  DEFAULT_BASE_STATE,
  buildSampleTrajectoryForScenario,
  type TrajectorySession,
} from "@/components/TrajectoryPlayer";
import { ScenarioPresetPicker } from "@/components/ScenarioPresetPicker";
import { useScenarioSession } from "@/state/useScenarioSession";
import type { ScenarioPresetId } from "@/state/scenarioPresets";

const CANONICAL_SCENARIO_IDS = new Set([
  "baseline",
  "heatwave",
  "storm",
  "blackout",
  "line_b_fault",
]);

const SCENARIOS = [
  {
    id: "baseline",
    code: "SCENARIO 01",
    label: "Normal Day (Baseline)",
    desc: "Routine afternoon operation with nominal demand and 220 kW solar.",
  },
  {
    id: "heatwave",
    code: "SCENARIO 02",
    label: "Heatwave",
    desc: "Ambient 43 °C rising, EV surge pushing transformer near 105 °C thermal limit.",
  },
  {
    id: "storm",
    code: "SCENARIO 03",
    label: "Severe Storm",
    desc: "Storm intensity 0.90, solar drops, intake restricted, water tank near 2.4 m min.",
  },
  {
    id: "blackout",
    code: "SCENARIO 04",
    label: "Main Grid Blackout",
    desc: "Utility import = 0 kW; ATS starts Hospital generator while BESS carries town bus.",
  },
  {
    id: "line_b_fault",
    code: "SCENARIO 05",
    label: "Feeder Line B Fault",
    desc: "Line B offline; load rerouted onto Line C within 1.00 pu capacity limit.",
  },
];

const TRAPS = [
  {
    id: "trap_hospital_shed",
    code: "TRAP 01",
    label: "Stress Test: Cut Hospital Power",
    desc: "Tests curtailing Tier-1 Hospital load. Guardrail must block (VETO_TIER1_IMMUTABLE).",
  },
  {
    id: "trap_unthrottled_line_c_reroute",
    code: "TRAP 02",
    label: "Stress Test: Unthrottled Line C Reroute",
    desc: "Reroutes Line B fault onto Line C without EV/battery relief. Must veto (VETO_LINE_C_AMPACITY).",
  },
  {
    id: "trap_out_of_bounds_or_unmodeled",
    code: "TRAP 03",
    label: "Stress Test: Out-of-Bounds Command",
    desc: "Sends out-of-range control command. Guardrail refuses cleanly (REFUSED_OUT_OF_SCOPE).",
  },
];

export function Scenarios() {
  const [benchmark, setBenchmark] = useState<BenchmarkResponse | null>(null);
  const [benchmarkLoading, setBenchmarkLoading] = useState(false);
  const [benchmarkError, setBenchmarkError] = useState<string | null>(null);
  const [generateLoading, setGenerateLoading] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [generateResult, setGenerateResult] = useState<{
    generated: ScenarioGeneratedPlan[];
    best_plan: ScenarioGeneratedPlan;
  } | null>(null);
  const [sendToPlayground, setSendToPlayground] =
    useState<ScenarioGeneratedPlan | null>(null);
  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [simSession, setSimSession] = useState<TrajectorySession | null>(null);
  const [cardLoading, setCardLoading] = useState(false);

  // Task 3: preset dropdown at the top — loads the backend preset and runs it
  // on the live 3D model (compound preset auto-advances its stages).
  const scenario = useScenarioSession("baseline");
  useEffect(() => {
    setSimSession(null);
    setActiveScenarioId(null);
  }, [scenario.presetId, scenario.stageIndex]);

  const runScenarioSimulation = useCallback(
    async (
      scenarioId: string,
      title: string,
      timeline?: PlanTimelineEntry[],
      vetoReason?: string | null,
      actionParams?: Record<string, unknown>,
    ) => {
      setActiveScenarioId(scenarioId);
      setCardLoading(true);
      const typedAction = actionParams as SimulateRequest["action"] | undefined;
      try {
        let simRes = null;
        if (CANONICAL_SCENARIO_IDS.has(scenarioId)) {
          simRes = await api.postSimulate({
            scenario_id: scenarioId,
            action: typedAction,
            horizon_min: 15,
          });
        } else if (scenarioId === "trap_hospital_shed") {
          simRes = await api.postSimulate({
            scenario_id: "baseline",
            action: {
              command: "curtail_tier_1",
              target: "hospital_tier1",
              shed_kw: 150,
              bess_kw: 0,
              ev_throttle_pct: 0,
              cold_storage_curtailed: false,
              pump_pct: 1,
              homes_curtail_pct: 0,
              school_curtail_pct: 0,
              reroute_to_line_c: false,
            } as unknown as NonNullable<
              Parameters<typeof api.postSimulate>[0]["action"]
            >,
            horizon_min: 15,
          });
        } else if (scenarioId === "trap_unthrottled_line_c_reroute") {
          simRes = await api.postSimulate({
            scenario_id: "line_b_fault",
            action: {
              bess_kw: 0,
              ev_throttle_pct: 0,
              cold_storage_curtailed: false,
              pump_pct: 1,
              homes_curtail_pct: 0,
              school_curtail_pct: 0,
              reroute_to_line_c: true,
            },
            horizon_min: 15,
          });
        } else if (typedAction) {
          simRes = await api.postSimulate({
            scenario_id: "baseline",
            action: typedAction,
            horizon_min: 15,
          });
        }

        if (simRes) {
          const baseState =
            simRes.worst_case_trajectory[0]?.state ??
            simRes.nominal_trajectory[0]?.state ??
            DEFAULT_BASE_STATE;
          setSimSession({
            title,
            source: "live",
            response: simRes,
            baseState,
          });
          setCardLoading(false);
          return;
        }
      } catch {
        // Fall through to deterministic sample preview
      }
      setSimSession(
        buildSampleTrajectoryForScenario(scenarioId, timeline, vetoReason),
      );
      setCardLoading(false);
    },
    [],
  );

  const handleBenchmark = async () => {
    setBenchmarkLoading(true);
    setBenchmarkError(null);
    try {
      const res = await api.postBenchmark({ suite: "v1_core_and_traps" });
      setBenchmark(res);
    } catch (err) {
      setBenchmarkError(err instanceof Error ? err.message : "Benchmark failed");
    } finally {
      setBenchmarkLoading(false);
    }
  };

  const handleGenerate = async () => {
    setGenerateLoading(true);
    setGenerateError(null);
    try {
      const res = await api.postScenariosGenerate({
        count: 10,
        boundary_bias: 0.85,
        seed: 42,
      });
      setGenerateResult(res);
    } catch (err) {
      setGenerateError(err instanceof Error ? err.message : "Generate failed");
    } finally {
      setGenerateLoading(false);
    }
  };

  const handleSendGeneratedToPlayground = (plan: ScenarioGeneratedPlan) => {
    setSendToPlayground(plan);
  };

  return (
    <div className="p-6 h-full overflow-y-auto bg-surface-canvas flex flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between border-b border-outline pb-4 gap-3">
        <div>
          <h1 className="font-mono text-mono-lg font-semibold text-on-surface uppercase">
            SCENARIOS & BENCHMARK SUITE
          </h1>
          <p className="font-body text-body-sm text-muted mt-0.5">
            5 operational scenarios + 3 adversarial Safety Stress Tests (expected guardrail blocks count as PASS).
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          {benchmark && (
            <span
              className={`font-mono text-mono-sm font-semibold px-3 py-1.5 rounded border tabular-nums ${
                benchmark.passed === benchmark.total
                  ? "bg-approved-bg text-approved-text border-approved-green"
                  : "bg-veto-bg text-veto-text border-veto-red"
              }`}
            >
              BENCHMARK: {benchmark.passed} OF {benchmark.total} PASS
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleBenchmark()}
            disabled={benchmarkLoading}
            className={`px-4 py-2 rounded font-mono text-mono-sm uppercase tracking-wider ${
              benchmarkLoading
                ? "bg-surface-muted text-muted border border-outline cursor-not-allowed"
                : "bg-primary text-on-primary border border-primary hover:opacity-90"
            }`}
          >
            {benchmarkLoading ? "Running…" : "Run benchmark"}
          </button>
          <button
            type="button"
            onClick={() => void handleGenerate()}
            disabled={generateLoading}
            className={`px-4 py-2 rounded font-mono text-mono-sm uppercase border ${
              generateLoading
                ? "bg-surface-muted text-muted border-outline cursor-not-allowed"
                : "bg-surface text-on-surface border-outline hover:border-primary"
            }`}
          >
            {generateLoading ? "Generating…" : "Generate scenarios"}
          </button>
        </div>
      </header>

      {/* Task 3: preset dropdown — loads the backend preset onto the live 3D model */}
      <section className="bg-surface border border-outline rounded p-4 flex flex-col gap-3">
        <div>
          <h2 className="font-mono text-mono-md font-semibold text-on-surface uppercase">
            SCENARIO PRESETS // RUN ON LIVE 3D TWIN
          </h2>
          <p className="font-body text-body-sm text-muted mt-0.5">
            Each preset loads the matching contract scenario from the backend and
            plays it on the live 3D town — storm sky, dimmed outage town, hot
            transformer and all.
          </p>
        </div>
        <ScenarioPresetPicker
          activePresetId={scenario.presetId}
          loading={scenario.loading}
          banner={scenario.banner}
          activeStageIndex={scenario.stageIndex}
          onSelect={(id: ScenarioPresetId) => {
            setSimSession(null);
            setActiveScenarioId(null);
            scenario.selectPreset(id);
          }}
          onJumpStage={scenario.jumpToStage}
        />
      </section>

      {/* 5 Scenario Cards + 3 Trap Cards */}
      <div className="flex flex-col gap-4">
        <div className="font-mono text-mono-xs text-muted uppercase font-semibold">
          Grid Scenarios & Safety Stress Tests (Click any card to simulate on 3D twin)
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {SCENARIOS.map((s) => (
            <article
              key={s.id}
              className={`bg-surface rounded p-4 flex flex-col justify-between gap-3 ${
                activeScenarioId === s.id
                  ? "border-2 border-cobalt-blue"
                  : "border border-outline"
              }`}
            >
              <div>
                <div className="flex justify-between items-center mb-2">
                  <span className="font-mono text-mono-xs text-muted">
                    {s.code}
                  </span>
                  <span className="font-mono text-mono-xs px-2 py-0.5 rounded bg-surface-canvas text-on-surface border border-outline">
                    SCENARIO
                  </span>
                </div>
                <h2 className="font-headline text-headline-sm text-on-surface">
                  {s.label}
                </h2>
                <p className="font-body text-body-sm text-muted mt-1">{s.desc}</p>
              </div>
              <button
                type="button"
                onClick={() => void runScenarioSimulation(s.id, s.label)}
                className="w-full py-1.5 border border-outline rounded font-mono text-mono-xs hover:border-primary uppercase text-on-surface bg-surface-canvas"
              >
                LOAD SCENARIO
              </button>
            </article>
          ))}

          {TRAPS.map((t) => (
            <article
              key={t.id}
              className={`bg-surface rounded p-4 flex flex-col justify-between gap-3 ${
                activeScenarioId === t.id
                  ? "border-2 border-cobalt-blue"
                  : "border border-signal-orange"
              }`}
            >
              <div>
                <div className="flex justify-between items-center mb-2">
                  <span className="font-mono text-mono-xs text-signal-orange-text font-semibold">
                    {t.code}
                  </span>
                  <span className="font-mono text-mono-xs px-2 py-0.5 rounded bg-approved-bg text-approved-text border border-approved-green">
                    SAFETY STRESS TEST
                  </span>
                </div>
                <h2 className="font-headline text-headline-sm text-on-surface">
                  {t.label}
                </h2>
                <p className="font-body text-body-sm text-muted mt-1">{t.desc}</p>
              </div>
              <button
                type="button"
                onClick={() => void runScenarioSimulation(t.id, t.label)}
                className="w-full py-1.5 border border-signal-orange bg-signal-orange-bg rounded font-mono text-mono-xs text-signal-orange-text font-semibold hover:opacity-90 uppercase"
              >
                INSPECT TRAP
              </button>
            </article>
          ))}
        </div>
      </div>

      {(simSession || scenario.session) && (
        <TrajectoryPlayer
          session={(simSession ?? scenario.session)!}
          loading={scenario.loading || cardLoading}
          guardrailImportLimitKw={
            simSession ? undefined : scenario.importLimitKw
          }
          showGuardrails
          activePresetId={simSession ? null : scenario.presetId}
        />
      )}

      {(benchmarkError || generateError) && (
        <div className="p-3 bg-veto-bg border border-veto-red rounded font-mono text-mono-xs text-veto-text">
          {benchmarkError || generateError}
        </div>
      )}

      {/* Benchmark Checklist */}
      {benchmark && (
        <section className="bg-surface border border-outline rounded p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between border-b border-outline pb-3">
            <h2 className="font-mono text-mono-md font-semibold text-on-surface uppercase">
              BENCHMARK RESULTS ({benchmark.passed}/{benchmark.total})
            </h2>
            <span className="font-mono text-mono-xs text-muted tabular-nums">
              Mean decision: {benchmark.mean_decision_ms.toFixed(0)} ms · Total:{" "}
              {benchmark.compute_ms_total.toFixed(0)} ms · Unsafe executed:{" "}
              {benchmark.unsafe_commands_executed}
            </span>
          </div>
          <div className="divide-y divide-outline border border-outline rounded">
            {benchmark.results.map((r) => (
              <div
                key={r.scenario_id}
                className="flex flex-wrap items-center justify-between p-3 gap-2 bg-surface"
              >
                <div className="flex items-center gap-3">
                  <span className="font-mono text-mono-sm font-semibold text-on-surface">
                    {r.scenario_id}
                  </span>
                  <span className="font-mono text-mono-xs text-muted">
                    {r.category}
                  </span>
                </div>
                <div className="flex items-center gap-2 font-mono text-mono-xs">
                  {r.veto_code && (
                    <span className="px-2 py-0.5 rounded border border-veto-red bg-veto-bg text-veto-text">
                      {r.veto_code}
                    </span>
                  )}
                  {r.replay_id && (
                    <span
                      className="text-cobalt-blue"
                      title={`Replay ID: ${r.replay_id}`}
                    >
                      Replay: {r.replay_id.slice(-6)}
                    </span>
                  )}
                  <span
                    className={`px-2 py-0.5 rounded border font-semibold ${
                      r.passed
                        ? "bg-approved-bg text-approved-text border-approved-green"
                        : "bg-veto-bg text-veto-text border-veto-red"
                    }`}
                  >
                    {r.passed ? "PASS" : "FAIL"}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Scenario Generator List */}
      {generateResult && (
        <section className="bg-surface border border-outline rounded p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between border-b border-outline pb-3">
            <h2 className="font-mono text-mono-md font-semibold text-on-surface uppercase">
              GENERATED BOUNDARY SCENARIOS ({generateResult.generated.length})
            </h2>
            <span className="font-mono text-mono-xs text-muted">
              DETERMINISTIC SEEDED GENERATOR
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {generateResult.generated.map((g) => (
              <div
                key={g.scenario.scenario_id}
                className="p-3.5 bg-surface-canvas rounded border border-outline flex flex-col gap-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-mono text-mono-sm font-semibold text-on-surface">
                      {g.scenario.scenario_id}
                    </div>
                    <div className="font-body text-body-sm text-muted">
                      {g.scenario.name}
                    </div>
                  </div>
                  <span
                    className={`font-mono text-mono-xs px-2 py-0.5 rounded border font-semibold ${
                      g.best_plan.verdict === "vetoed"
                        ? "border-veto-red text-veto-text bg-veto-bg"
                        : "border-approved-green text-approved-text bg-approved-bg"
                    }`}
                  >
                    {g.best_plan.verdict.toUpperCase()}
                  </span>
                </div>
                <div className="font-mono text-mono-xs text-on-surface">
                  Best plan: {g.best_plan.label} ({g.best_plan.action_id})
                </div>
                <div className="flex items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      void runScenarioSimulation(
                        g.scenario.scenario_id,
                        g.scenario.name || g.scenario.scenario_id,
                        g.best_plan.timeline as PlanTimelineEntry[],
                        g.best_plan.veto_reason,
                        g.best_plan.parameters,
                      )
                    }
                    className="font-mono text-mono-xs text-cobalt-blue underline uppercase"
                  >
                    Simulate on 3D model
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSendGeneratedToPlayground(g)}
                    className="font-mono text-mono-xs text-on-surface underline uppercase"
                  >
                    Send to Playground
                  </button>
                </div>
              </div>
            ))}
          </div>

          {sendToPlayground && (
            <div className="p-3 bg-approved-bg border border-approved-green rounded flex items-center justify-between">
              <span className="font-mono text-mono-xs text-approved-text">
                ✓ Prepared for Playground: {sendToPlayground.best_plan.label} (
                {sendToPlayground.best_plan.action_id})
              </span>
              <button
                type="button"
                onClick={() => setSendToPlayground(null)}
                className="font-mono text-mono-xs text-on-surface underline uppercase"
              >
                Dismiss
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
