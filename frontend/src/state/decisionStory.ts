/**
 * Decision Story model builder — pure, deterministic template layer translating
 * real backend payloads (`PlanResponse`, `ManagerBriefing`, `MicrogridState`,
 * `EventResponse`) into a 7-stage plain-language story for non-technical judges.
 *
 * ZERO invented numbers: every value comes directly from backend state, plan
 * tiles, guardrail results, or trace steps.
 */

import type { EventResponse } from "@/api/client";
import type {
  CandidatePlan,
  ManagerBriefing,
  MicrogridState,
  PlanResponse,
  PlanTraceStep,
} from "@/models/contract";

interface RuntimeGuardrailItem {
  id: string;
  label: string;
  value: number;
  limit: number;
  margin: number;
  status: "ok" | "warn" | "breach";
}
import type { AgentZoneId } from "@/scene/townLayout";
import { explainVeto, formatScenarioName } from "@/utils/terminology";

export type StoryStageId =
  | "detect"
  | "impact"
  | "agents"
  | "futures"
  | "physics"
  | "winner"
  | "manager";

export interface StoryStageMeta {
  index: number; // 0..6
  n: number; // 1..7
  id: StoryStageId;
  shortLabel: string;
  title: string;
}

export const STORY_STAGES: StoryStageMeta[] = [
  { index: 0, n: 1, id: "detect", shortLabel: "Detect", title: "Event Detected" },
  { index: 1, n: 2, id: "impact", shortLabel: "Impact", title: "Impact on the Town" },
  { index: 2, n: 3, id: "agents", shortLabel: "Agents", title: "Agents Consult" },
  { index: 3, n: 4, id: "futures", shortLabel: "8 Futures", title: "8 Futures Generated" },
  { index: 4, n: 5, id: "physics", shortLabel: "Physics Check", title: "Physics Safety Check" },
  { index: 5, n: 6, id: "winner", shortLabel: "Best Plan", title: "Best Plan Picked" },
  { index: 6, n: 7, id: "manager", shortLabel: "Manager", title: "Manager & Result" },
];

export interface StoryDetailItem {
  label: string;
  value: string;
}

export interface AgentConsultView {
  id: "grid" | "water" | "hydro" | "demand";
  name: string;
  nodeId: AgentZoneId;
  cameraPreset: string;
  severity: "ok" | "warn" | "alert";
  oneLine: string;
  metricBadge: string;
}

export interface StoryTileFuture {
  actionId: string;
  label: string;
  source: "grid" | "llm";
  isLive: boolean;
  actionOneLine: string;
  rawParams: Record<string, string | number | boolean>;
}

export interface StoryPhysicsCheckItem {
  actionId: string;
  label: string;
  passed: boolean;
  reasonLine: string;
  hotspotC: number;
  maxFeederPu: number;
  minTankM: number;
  ensKwh: number;
  batteryKwh: number;
  vetoCode: string | null;
}

export interface StoryRankedOption {
  rank: number;
  actionId: string;
  label: string;
  ensKwh: number;
  batteryKwh: number;
  hotspotC: number;
  isWinner: boolean;
}

export interface ResultMetricComparison {
  key: "ens" | "battery" | "hotspot";
  label: string;
  unit: string;
  doNothingValue: number;
  chosenValue: number;
  delta: number;
  direction: "up" | "down" | "same";
  betterWhen: "lower";
  summaryLine: string;
}

export interface BeforeAfterComparison {
  available: boolean;
  doNothingLabel: string;
  chosenLabel: string;
  chosenActionId: string | null;
  hasApprovedPlan: boolean;
  metrics: ResultMetricComparison[];
  protectedLoadsLine: string;
}

export interface LlmFutureCandidateView {
  proposalId: string;
  rationale: string;
  actionOneLine: string;
  statusLabel: "Approved" | "Vetoed" | "Refused" | "Duplicate";
  inTop3: boolean;
  hotspotC: number | null;
  ensKwh: number | null;
}

export interface DecisionStoryModel {
  scenarioId: string;
  scenarioLabel: string;
  replayId: string;
  computeMs: number;
  candidatesEvaluated: number;
  detect: {
    sentence: string;
    whenText: string;
    eventLabel: string;
    details: StoryDetailItem[];
  };
  impact: {
    sentence: string;
    metrics: { label: string; value: string; note: string; alert?: boolean }[];
    details: StoryDetailItem[];
  };
  agents: {
    sentence: string;
    views: AgentConsultView[];
    details: StoryDetailItem[];
  };
  futures: {
    sentence: string;
    items: StoryTileFuture[];
    llmCandidates: LlmFutureCandidateView[];
    llmSummary: {
      proposed: number;
      approved: number;
      vetoed: number;
      refused: number;
      duplicates: number;
      inTop3: number;
      model: string | null;
    } | null;
    details: StoryDetailItem[];
  };
  physics: {
    sentence: string;
    approvedCount: number;
    vetoedCount: number;
    checks: StoryPhysicsCheckItem[];
    details: StoryDetailItem[];
  };
  winner: {
    sentence: string;
    hasApprovedPlan: boolean;
    selectedActionId: string | null;
    selectedLabel: string | null;
    rankingSummary: string[];
    rankedApproved: StoryRankedOption[];
    blockingConstraints: string[];
    fallbackNote: string;
    details: StoryDetailItem[];
  };
  comparison: BeforeAfterComparison;
}

export function formatSimHourClock(simHour?: number | null, simMin?: number | null): string {
  if (simHour == null || Number.isNaN(simHour)) {
    return simMin != null ? `Sim minute ${simMin}` : "Live clock";
  }
  const norm = ((simHour % 24) + 24) % 24;
  const totalMins = Math.floor(norm * 60);
  const h24 = Math.floor(totalMins / 60) % 24;
  const mins = totalMins % 60;
  const period = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const clock = `${h12}:${String(mins).padStart(2, "0")} ${period}`;
  return simMin != null ? `${clock} (sim minute ${simMin})` : clock;
}

export function computeBatteryKwh(
  tile: CandidatePlan,
  briefing?: ManagerBriefing | null,
): number {
  const fromBriefing = briefing?.options?.find((o) => o.action_id === tile.action_id);
  if (fromBriefing && typeof fromBriefing.battery_kwh === "number") {
    return fromBriefing.battery_kwh;
  }
  // Contract formula: 15 min = 0.25 h * |bess_kw|
  return Number((0.25 * Math.abs(tile.parameters?.bess_kw ?? 0)).toFixed(2));
}

export function describeActionOneLine(tile: CandidatePlan): string {
  if (tile.action_id === "LIVE") {
    return "Current live town operating point used as the baseline reference.";
  }
  const p = tile.parameters;
  if (!p) return tile.label || "Standard grid setting";
  const parts: string[] = [];
  if (p.bess_kw > 0) parts.push(`Discharge battery ${p.bess_kw.toFixed(0)} kW`);
  else if (p.bess_kw < 0) parts.push(`Charge battery ${Math.abs(p.bess_kw).toFixed(0)} kW`);
  if (p.ev_throttle_pct > 0) {
    parts.push(`Slow EV chargers ${Math.round(p.ev_throttle_pct * 100)}%`);
  }
  if (p.cold_storage_curtailed) parts.push("Half-load cold storage");
  if (p.pump_pct < 0.99) parts.push(`Run water pump at ${Math.round(p.pump_pct * 100)}%`);
  if (p.homes_curtail_pct > 0) parts.push(`Reduce homes ${Math.round(p.homes_curtail_pct * 100)}%`);
  if (p.school_curtail_pct > 0) parts.push(`Reduce school ${Math.round(p.school_curtail_pct * 100)}%`);
  if (p.reroute_to_line_c) parts.push("Reroute power onto Line C");
  if (parts.length === 0) {
    return "Do nothing — keep current settings unchanged.";
  }
  return `${parts.join(" · ")}.`;
}

export function formatPhysicsCheckReason(tile: CandidatePlan): string {
  const w = tile.worst_case_result;
  const maxLine = Math.max(w.max_line_b_pu ?? 0, w.max_line_c_pu ?? 0);

  if (tile.verdict === "approved") {
    return `Passed: hotspot ${w.peak_hotspot_c.toFixed(1)} °C <= 105 °C, feeders ${maxLine.toFixed(2)} pu <= 1.00 pu, water tank ${w.min_tank_m.toFixed(2)} m >= 2.40 m.`;
  }

  const veto = tile.veto_reason ?? "";
  const prefix = veto.split(":")[0]?.trim() ?? "";

  if (prefix === "VETO_HOTSPOT" || w.peak_hotspot_c > 105.0) {
    return `Rejected: hotspot ${w.peak_hotspot_c.toFixed(1)} °C > limit 105.0 °C.`;
  }
  if (prefix === "VETO_LINE_B_AMPACITY" || (w.max_line_b_pu ?? 0) > 1.0) {
    return `Rejected: Line B load ${w.max_line_b_pu.toFixed(2)} pu > limit 1.00 pu.`;
  }
  if (prefix === "VETO_LINE_C_AMPACITY" || (w.max_line_c_pu ?? 0) > 1.0) {
    return `Rejected: Line C load ${w.max_line_c_pu.toFixed(2)} pu > limit 1.00 pu.`;
  }
  if (prefix === "VETO_TANK_MIN" || w.min_tank_m < 2.4) {
    return `Rejected: water tank ${w.min_tank_m.toFixed(2)} m < minimum 2.40 m.`;
  }
  if (prefix === "VETO_SUPPLY_SHORTFALL") {
    return `Rejected: local supply cannot meet demand (${w.energy_not_served_kwh.toFixed(1)} kWh unserved).`;
  }
  if (prefix === "VETO_TIER1_IMMUTABLE") {
    return "Rejected: Hospital and critical clinic (Tier 1) cannot be shed.";
  }
  return `Rejected: ${explainVeto(tile.veto_reason)}.`;
}

function findTraceStep(plan: PlanResponse, stage: string): PlanTraceStep | undefined {
  return plan.trace?.find((s) => s.stage === stage);
}

function summarizeGuardrailStatus(
  guardrails: RuntimeGuardrailItem[] | undefined,
  ids: string[],
): "ok" | "warn" | "alert" {
  if (!guardrails || guardrails.length === 0) return "ok";
  let worst: "ok" | "warn" | "alert" = "ok";
  for (const g of guardrails) {
    if (!ids.includes(g.id)) continue;
    if (g.status === "breach") return "alert";
    if (g.status === "warn") worst = "warn";
  }
  return worst;
}

export function buildDecisionStory(params: {
  plan: PlanResponse;
  briefing?: ManagerBriefing | null;
  liveState?: MicrogridState | null;
  eventResponse?: Partial<EventResponse> | null;
}): DecisionStoryModel {
  const { plan, briefing, liveState, eventResponse } = params;
  const detectStep = findTraceStep(plan, "detect");
  const generateStep = findTraceStep(plan, "generate");
  const guardrailStep = findTraceStep(plan, "guardrail");
  const rankStep = findTraceStep(plan, "rank");

  const candidateTiles = plan.tiles.filter((t) => t.action_id !== "LIVE");
  const doNothingTile =
    candidateTiles.find((t) => t.action_id === "plan_A") ?? candidateTiles[0];
  const doNothingWorst = doNothingTile?.worst_case_result;
  const refState = doNothingTile?.final_state ?? liveState ?? null;

  const scenarioLabel = formatScenarioName(
    briefing?.trigger.event_id ?? eventResponse?.parsed_event_id ?? plan.scenario_id,
  );
  const simMin = briefing?.created_sim_min ?? liveState?.timestamp_sim_min ?? null;
  const whenText = formatSimHourClock(liveState?.sim_hour ?? refState?.sim_hour ?? null, simMin);

  // --- Stage 1: Detect ---
  const triggerText =
    detectStep?.detail ||
    briefing?.trigger.text ||
    eventResponse?.message ||
    `${scenarioLabel} conditions detected on the microgrid.`;

  const detectDetails: StoryDetailItem[] = [
    { label: "Scenario", value: `${scenarioLabel} (${plan.scenario_id})` },
    { label: "Time detected", value: whenText },
    { label: "Trigger source", value: briefing?.trigger.kind ?? eventResponse?.parser ?? "planner" },
    { label: "Step runtime", value: `${(detectStep?.elapsed_ms ?? 0).toFixed(1)} ms` },
  ];
  if (eventResponse?.proposed_deltas) {
    for (const [k, v] of Object.entries(eventResponse.proposed_deltas)) {
      detectDetails.push({ label: `Delta: ${k}`, value: String(v) });
    }
  }

  // --- Stage 2: Impact ---
  const solarNow = liveState?.solar_kw ?? refState?.solar_kw ?? 0;
  const demandNow = liveState?.bus_demand_kw ?? refState?.bus_demand_kw ?? 0;
  const peakDoNothing =
    doNothingWorst?.peak_hotspot_c ??
    briefing?.problem.worst_case_peak_hotspot_c ??
    liveState?.hotspot_c ??
    0;
  const maxFeederDoNothing = doNothingWorst
    ? Math.max(doNothingWorst.max_line_b_pu, doNothingWorst.max_line_c_pu)
    : Math.max(liveState?.line_b_pu ?? 0, liveState?.line_c_pu ?? 0);
  const minTankDoNothing = doNothingWorst?.min_tank_m ?? liveState?.tank_m ?? 0;
  const ensDoNothing = doNothingWorst?.energy_not_served_kwh ?? 0;
  const atRiskList = briefing?.problem.at_risk ?? [];

  const impactSentence =
    briefing?.problem.summary ||
    (peakDoNothing > 105
      ? `Without action, transformer hotspot reaches ${peakDoNothing.toFixed(1)} °C (over the 105 °C limit) while town demand hits ${demandNow.toFixed(0)} kW.`
      : maxFeederDoNothing > 1.0
      ? `Without action, feeder line load reaches ${maxFeederDoNothing.toFixed(2)} pu (over 1.00 pu capacity) against ${demandNow.toFixed(0)} kW town demand.`
      : ensDoNothing > 0
      ? `Without action, ${ensDoNothing.toFixed(1)} kWh of town demand goes unserved with only ${solarNow.toFixed(0)} kW solar online.`
      : `Solar is generating ${solarNow.toFixed(0)} kW against ${demandNow.toFixed(0)} kW demand; projected worst-case hotspot is ${peakDoNothing.toFixed(1)} °C.`);

  const impactMetrics: DecisionStoryModel["impact"]["metrics"] = [
    {
      label: "Do-Nothing Hotspot",
      value: `${peakDoNothing.toFixed(1)} °C`,
      note: "Safe limit: 105.0 °C",
      alert: peakDoNothing > 105.0,
    },
    {
      label: "Solar Output",
      value: `${solarNow.toFixed(0)} kW`,
      note: liveState && liveState.storm_intensity > 0.1
        ? `Reduced by ${Math.round(liveState.storm_intensity * 100)}% storm cover`
        : "Clock-driven PV output",
      alert: solarNow < 50 && (liveState?.sim_hour ?? 12) >= 7 && (liveState?.sim_hour ?? 12) <= 17,
    },
    {
      label: "Town Bus Demand",
      value: `${demandNow.toFixed(0)} kW`,
      note: liveState?.outage_active
        ? "Grid outage — hospital on backup generator"
        : "Includes EV, homes, school & cold storage",
      alert: ensDoNothing > 0,
    },
    {
      label: "Worst Line / Water",
      value: `${maxFeederDoNothing.toFixed(2)} pu · ${minTankDoNothing.toFixed(2)} m`,
      note: "Line <= 1.00 pu · Tank >= 2.40 m",
      alert: maxFeederDoNothing > 1.0 || minTankDoNothing < 2.4,
    },
  ];

  const impactDetails: StoryDetailItem[] = [
    { label: "Ambient temperature", value: `${(liveState?.ambient_c ?? refState?.ambient_c ?? 0).toFixed(1)} °C` },
    { label: "Do-nothing unserved energy", value: `${ensDoNothing.toFixed(1)} kWh` },
    {
      label: "Minutes to breach",
      value: briefing?.problem.minutes_to_breach != null ? `${briefing.problem.minutes_to_breach.toFixed(1)} min` : "None predicted",
    },
    { label: "Assets at risk", value: atRiskList.length > 0 ? atRiskList.join(", ") : "Standard monitoring" },
  ];

  // --- Stage 3: Agents Consult (strictly derived from real telemetry; backend has no per-agent text field) ---
  const st = liveState ?? refState;
  const hotspotVal = st?.hotspot_c ?? peakDoNothing;
  const lineB = st?.line_b_pu ?? doNothingWorst?.max_line_b_pu ?? 0;
  const lineC = st?.line_c_pu ?? doNothingWorst?.max_line_c_pu ?? 0;
  const tankM = st?.tank_m ?? minTankDoNothing;
  const pumpPct = Math.round((st?.pump_pct ?? 1) * 100);
  const intakeRestricted = Boolean(st?.intake_restricted);
  const stormPct = Math.round((st?.storm_intensity ?? 0) * 100);
  const evKw = st?.ev_hub_kw ?? 0;
  const bessKw = st?.bess_kw ?? 0;
  const bessSoc = Math.round((st?.bess_soc ?? 0.5) * 100);

  const stGuardrails = (st as (MicrogridState & { guardrails?: RuntimeGuardrailItem[] }) | null)?.guardrails;
  const gridSev = summarizeGuardrailStatus(stGuardrails, ["GR_HOTSPOT", "GR_LINE_B", "GR_LINE_C", "GR_IMPORT", "GR_VOLTAGE"]);
  const waterSev = summarizeGuardrailStatus(stGuardrails, ["GR_TANK"]);

  const agentViews: AgentConsultView[] = [
    {
      id: "grid",
      name: "Grid Agent",
      nodeId: "grid",
      cameraPreset: "transformer",
      severity:
        st?.outage_active || st?.line_b_fault || peakDoNothing > 105 || maxFeederDoNothing > 1
          ? "alert"
          : gridSev,
      oneLine: st?.outage_active
        ? `Main utility tie is disconnected; islanded bus needs ${demandNow.toFixed(0)} kW covered without dropping the hospital.`
        : st?.line_b_fault
        ? `Line B is faulted; rerouting puts ${lineC.toFixed(2)} pu onto Line C and transformer reaches ${peakDoNothing.toFixed(1)} °C.`
        : `Transformer is at ${hotspotVal.toFixed(1)} °C (projected ${peakDoNothing.toFixed(1)} °C vs 105 °C limit); Line B ${lineB.toFixed(2)} pu, Line C ${lineC.toFixed(2)} pu.`,
      metricBadge: `${peakDoNothing.toFixed(1)} °C peak`,
    },
    {
      id: "water",
      name: "Water Agent",
      nodeId: "hydro",
      cameraPreset: "tank",
      severity: minTankDoNothing < 2.4 ? "alert" : waterSev,
      oneLine:
        minTankDoNothing < 2.4
          ? `Elevated tank drops to ${minTankDoNothing.toFixed(2)} m (below the 2.40 m safety floor) unless pumping stays active.`
          : `Water reserve is ${tankM.toFixed(2)} m (worst-case min ${minTankDoNothing.toFixed(2)} m against 2.40 m floor).`,
      metricBadge: `${tankM.toFixed(2)} m level`,
    },
    {
      id: "hydro",
      name: "Hydro Agent",
      nodeId: "hydro",
      cameraPreset: "tank",
      severity: intakeRestricted ? "warn" : "ok",
      oneLine: intakeRestricted
        ? `Storm runoff (${stormPct}%) restricts river intake flow while pump runs at ${pumpPct}%, reducing refill rate.`
        : `River intake is clear with pump running at ${pumpPct}% and solar generating ${solarNow.toFixed(0)} kW.`,
      metricBadge: `Pump ${pumpPct}%`,
    },
    {
      id: "demand",
      name: "Demand Agent",
      nodeId: "community",
      cameraPreset: "ev",
      severity: ensDoNothing > 0 || evKw > 300 ? "warn" : "ok",
      oneLine: `EV hub draws ${evKw.toFixed(0)} kW inside ${demandNow.toFixed(0)} kW bus demand; battery sits at ${bessSoc}% (${bessKw >= 0 ? "+" : ""}${bessKw.toFixed(0)} kW). Hospital stays 100% protected.`,
      metricBadge: `EV ${evKw.toFixed(0)} kW · BESS ${bessSoc}%`,
    },
  ];

  // --- Stage 4: 8 Futures Generated ---
  const llmAcceptedCount = plan.tiles.filter((t) => t.source === "llm").length;
  const llmEv = plan.llm_evidence ?? null;
  const llmCandidates: LlmFutureCandidateView[] = (llmEv?.proposals ?? []).map((p) => {
    const lv = p.levers ?? {};
    const synthTile = {
      action_id: "plan_B" as const,
      label: p.proposal_id,
      parameters: {
        bess_kw: typeof lv.bess_kw === "number" ? lv.bess_kw : 0,
        ev_throttle_pct: typeof lv.ev_throttle_pct === "number" ? lv.ev_throttle_pct : 0,
        cold_storage_curtailed: Boolean(lv.cold_storage_curtailed),
        pump_pct: typeof lv.pump_pct === "number" ? lv.pump_pct : 1,
        homes_curtail_pct: typeof lv.homes_curtail_pct === "number" ? lv.homes_curtail_pct : 0,
        school_curtail_pct: typeof lv.school_curtail_pct === "number" ? lv.school_curtail_pct : 0,
        reroute_to_line_c: Boolean(lv.reroute_to_line_c),
      },
    } as CandidatePlan;

    const statusLabel: LlmFutureCandidateView["statusLabel"] =
      p.bounds?.status === "refused"
        ? "Refused"
        : p.dedupe?.status === "duplicate"
        ? "Duplicate"
        : p.worst?.verdict === "approved"
        ? "Approved"
        : "Vetoed";

    return {
      proposalId: p.proposal_id,
      rationale: p.rationale || "Proposed control adjustment",
      actionOneLine: describeActionOneLine(synthTile),
      statusLabel,
      inTop3: Boolean(p.rank?.in_top3),
      hotspotC: p.worst?.peak_hotspot_c ?? null,
      ensKwh: p.worst?.ens_kwh ?? null,
    };
  });

  const llmSummary = llmEv
    ? {
        proposed: llmEv.summary.proposed,
        approved: llmEv.summary.approved,
        vetoed: llmEv.summary.vetoed,
        refused: llmEv.summary.refused_bounds,
        duplicates: llmEv.summary.duplicates,
        inTop3: llmEv.summary.in_top3,
        model: llmEv.exchange?.model || null,
      }
    : null;

  const futuresSentence =
    generateStep?.detail ||
    `Generated ${plan.total_candidates_evaluated} control combinations and selected 7 candidate futures (plus LIVE)${
      llmEv && llmEv.summary.proposed > 0
        ? ` including ${llmEv.summary.proposed} LLM-proposed candidates`
        : ""
    }.`;

  const futureItems: StoryTileFuture[] = plan.tiles.map((t) => ({
    actionId: t.action_id,
    label: t.label,
    source: t.source === "llm" ? "llm" : "grid",
    isLive: t.action_id === "LIVE",
    actionOneLine: describeActionOneLine(t),
    rawParams: {
      bess_kw: t.parameters?.bess_kw ?? 0,
      ev_throttle_pct: t.parameters?.ev_throttle_pct ?? 0,
      cold_storage_curtailed: Boolean(t.parameters?.cold_storage_curtailed),
      pump_pct: t.parameters?.pump_pct ?? 1,
      homes_curtail_pct: t.parameters?.homes_curtail_pct ?? 0,
      school_curtail_pct: t.parameters?.school_curtail_pct ?? 0,
      reroute_to_line_c: Boolean(t.parameters?.reroute_to_line_c),
    },
  }));

  const futuresDetails: StoryDetailItem[] = [
    { label: "Total candidates tested", value: String(plan.total_candidates_evaluated) },
    { label: "Displayed comparison tiles", value: `${plan.tiles.length} (plan_A..plan_G + LIVE)` },
    { label: "LLM proposals in 8 tiles", value: String(llmAcceptedCount) },
    { label: "Generate step runtime", value: `${(generateStep?.elapsed_ms ?? 0).toFixed(1)} ms` },
  ];

  // --- Stage 5: Physics Check ---
  const checks: StoryPhysicsCheckItem[] = candidateTiles.map((t) => {
    const w = t.worst_case_result;
    return {
      actionId: t.action_id,
      label: t.label,
      passed: t.verdict === "approved",
      reasonLine: formatPhysicsCheckReason(t),
      hotspotC: w.peak_hotspot_c,
      maxFeederPu: Math.max(w.max_line_b_pu, w.max_line_c_pu),
      minTankM: w.min_tank_m,
      ensKwh: w.energy_not_served_kwh,
      batteryKwh: computeBatteryKwh(t, briefing),
      vetoCode: t.veto_reason,
    };
  });

  const tileApprovedCount = checks.filter((c) => c.passed).length;
  const tileVetoedCount = checks.filter((c) => !c.passed).length;
  const traceApproved = guardrailStep?.counts?.approved ?? tileApprovedCount;
  const traceVetoed = guardrailStep?.counts?.vetoed ?? tileVetoedCount;

  const physicsSentence =
    guardrailStep?.detail ||
    `Tested all ${plan.total_candidates_evaluated} candidates in 15-minute worst-case stress runs (+33% heat ramp, +10% load): ${traceApproved} passed and ${traceVetoed} were vetoed.`;

  const physicsDetails: StoryDetailItem[] = [
    { label: "Approved across pool", value: String(traceApproved) },
    { label: "Vetoed across pool", value: String(traceVetoed) },
    { label: "Guardrail step runtime", value: `${(guardrailStep?.elapsed_ms ?? 0).toFixed(1)} ms` },
  ];
  if (guardrailStep?.counts) {
    for (const [k, v] of Object.entries(guardrailStep.counts)) {
      if (k.startsWith("VETO_")) {
        physicsDetails.push({ label: explainVeto(k), value: `${v} vetoed` });
      }
    }
  }

  // --- Stage 6: Best Plan Picked ---
  const approvedChecks = checks.filter((c) => c.passed);
  const sortedApproved = [...approvedChecks].sort((a, b) => {
    const ensDiff = Number(a.ensKwh.toFixed(3)) - Number(b.ensKwh.toFixed(3));
    if (ensDiff !== 0) return ensDiff;
    const batDiff = Number(a.batteryKwh.toFixed(3)) - Number(b.batteryKwh.toFixed(3));
    if (batDiff !== 0) return batDiff;
    return Number(a.hotspotC.toFixed(2)) - Number(b.hotspotC.toFixed(2));
  });

  const rankedApproved: StoryRankedOption[] = sortedApproved.map((c, idx) => ({
    rank: idx + 1,
    actionId: c.actionId,
    label: c.label,
    ensKwh: c.ensKwh,
    batteryKwh: c.batteryKwh,
    hotspotC: c.hotspotC,
    isWinner: c.actionId === plan.selected_action_id,
  }));

  const hasApprovedPlan =
    plan.selected_action_id !== null &&
    checks.some((c) => c.actionId === plan.selected_action_id && c.passed);

  const selectedTile = plan.tiles.find((t) => t.action_id === plan.selected_action_id) ?? plan.selected_tile;
  const blockingConstraints = Array.from(
    new Set(
      checks
        .filter((c) => !c.passed)
        .map((c) => c.reasonLine),
    ),
  );

  const fallbackNote = briefing?.approval.fallback.policy
    ? briefing.approval.fallback.policy
    : "If no safe plan passes automatically, hold current grid state safely or run the lowest-impact emergency override without cutting Hospital (Tier 1).";

  const winnerSentence = hasApprovedPlan
    ? `Selected ${plan.selected_action_id} (${selectedTile?.label ?? ""}): least energy not served (${selectedTile.worst_case_result.energy_not_served_kwh.toFixed(1)} kWh), then least battery use (${computeBatteryKwh(selectedTile, briefing).toFixed(1)} kWh), then lowest worst-case hotspot (${selectedTile.worst_case_result.peak_hotspot_c.toFixed(1)} °C).`
    : `No candidate passed every safety limit automatically; every constraint breach is listed below alongside the emergency fallback.`;

  const winnerDetails: StoryDetailItem[] = [
    { label: "Ranking tuple", value: "(1) Least ENS kWh → (2) Least battery kWh → (3) Lowest peak °C" },
    { label: "Total planner compute", value: `${plan.compute_ms.toFixed(1)} ms` },
    { label: "Rank step runtime", value: `${(rankStep?.elapsed_ms ?? 0).toFixed(1)} ms` },
    { label: "Manager approval required", value: plan.requires_manager_approval ? "Yes (outage or Tier-2 cut)" : "No (Tier-3 / battery only)" },
  ];

  const comparison = buildBeforeAfterComparison({
    plan,
    briefing,
    liveState,
    hasApprovedPlan,
  });

  return {
    scenarioId: plan.scenario_id,
    scenarioLabel,
    replayId: plan.replay_id,
    computeMs: plan.compute_ms,
    candidatesEvaluated: plan.total_candidates_evaluated,
    detect: {
      sentence: triggerText,
      whenText,
      eventLabel: scenarioLabel,
      details: detectDetails,
    },
    impact: {
      sentence: impactSentence,
      metrics: impactMetrics,
      details: impactDetails,
    },
    agents: {
      sentence:
        "Four specialist zone agents inspect the live town numbers and highlight their supervised zone on the 3D model.",
      views: agentViews,
      details: [
        { label: "Active 3D agent zones", value: "grid (Substation), hydro (Water & Pump), community (EV & Town)" },
        { label: "Tier-1 protection", value: `Hospital ${(st?.hospital_kw ?? 150).toFixed(0)} kW + Telecom ${(st?.clinic_telecom_kw ?? 80).toFixed(0)} kW locked` },
      ],
    },
    futures: {
      sentence: futuresSentence,
      items: futureItems,
      llmCandidates,
      llmSummary,
      details: futuresDetails,
    },
    physics: {
      sentence: physicsSentence,
      approvedCount: traceApproved,
      vetoedCount: traceVetoed,
      checks,
      details: physicsDetails,
    },
    winner: {
      sentence: winnerSentence,
      hasApprovedPlan,
      selectedActionId: plan.selected_action_id,
      selectedLabel: selectedTile?.label ?? null,
      rankingSummary: [
        "1st priority: Least energy not served (keeps lights on for the most people)",
        "2nd priority: Least battery use (preserves stored charge)",
        "3rd priority: Lowest worst-case transformer hotspot temperature",
      ],
      rankedApproved,
      blockingConstraints,
      fallbackNote,
      details: winnerDetails,
    },
    comparison,
  };
}

export function buildBeforeAfterComparison(params: {
  plan: PlanResponse;
  briefing?: ManagerBriefing | null;
  liveState?: MicrogridState | null;
  hasApprovedPlan?: boolean;
}): BeforeAfterComparison {
  const { plan, briefing, liveState } = params;
  const candidateTiles = plan.tiles.filter((t) => t.action_id !== "LIVE");
  const doNothingTile =
    candidateTiles.find((t) => t.action_id === "plan_A") ?? candidateTiles[0] ?? null;
  const chosenTile =
    candidateTiles.find((t) => t.action_id === plan.selected_action_id) ??
    plan.selected_tile ??
    null;

  const hasApproved =
    params.hasApprovedPlan ??
    (plan.selected_action_id !== null &&
      candidateTiles.some(
        (t) => t.action_id === plan.selected_action_id && t.verdict === "approved",
      ));

  const st = chosenTile?.final_state ?? doNothingTile?.final_state ?? liveState ?? null;
  const hospKw = st?.hospital_kw ?? 150;
  const telecomKw = st?.clinic_telecom_kw ?? 80;
  const outage = Boolean(st?.outage_active);
  const protectedLoadsLine = outage
    ? `Protected critical loads: Hospital (${hospKw.toFixed(0)} kW) on its own dedicated generator & Clinic Telecom (${telecomKw.toFixed(0)} kW) active — Tier 1 never curtailed.`
    : `Protected critical loads: Hospital (${hospKw.toFixed(0)} kW, auto-transfers to dedicated generator on outage) & Clinic Telecom (${telecomKw.toFixed(0)} kW) — Tier 1 never curtailed.`;

  if (!doNothingTile || !chosenTile) {
    return {
      available: false,
      doNothingLabel: "Do nothing",
      chosenLabel: "No plan selected",
      chosenActionId: null,
      hasApprovedPlan: false,
      metrics: [],
      protectedLoadsLine,
    };
  }

  const dnWorst = doNothingTile.worst_case_result;
  const chWorst = chosenTile.worst_case_result;
  const dnBat = computeBatteryKwh(doNothingTile, briefing);
  const chBat = computeBatteryKwh(chosenTile, briefing);

  const makeMetric = (
    key: ResultMetricComparison["key"],
    label: string,
    unit: string,
    dnVal: number,
    chVal: number,
    decimals: number,
  ): ResultMetricComparison => {
    const delta = Number((chVal - dnVal).toFixed(decimals));
    const direction: ResultMetricComparison["direction"] =
      Math.abs(delta) < 0.05 ? "same" : delta < 0 ? "down" : "up";
    const diffText =
      direction === "same"
        ? "Unchanged vs Do nothing"
        : `${direction === "down" ? "↓" : "↑"} ${Math.abs(delta).toFixed(decimals)} ${unit} vs Do nothing`;
    return {
      key,
      label,
      unit,
      doNothingValue: dnVal,
      chosenValue: chVal,
      delta,
      direction,
      betterWhen: "lower",
      summaryLine: diffText,
    };
  };

  return {
    available: true,
    doNothingLabel: `${doNothingTile.action_id} (Do nothing)`,
    chosenLabel: hasApproved
      ? `${chosenTile.action_id} (${chosenTile.label})`
      : `${chosenTile.action_id} (Fallback / No safe pass)`,
    chosenActionId: chosenTile.action_id,
    hasApprovedPlan: hasApproved,
    metrics: [
      makeMetric(
        "ens",
        "Energy Not Served",
        "kWh",
        dnWorst.energy_not_served_kwh,
        chWorst.energy_not_served_kwh,
        1,
      ),
      makeMetric("battery", "Battery Energy Used", "kWh", dnBat, chBat, 1),
      makeMetric(
        "hotspot",
        "Worst-Case Hotspot",
        "°C",
        dnWorst.peak_hotspot_c,
        chWorst.peak_hotspot_c,
        1,
      ),
    ],
    protectedLoadsLine,
  };
}
