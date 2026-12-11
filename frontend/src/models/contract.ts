/**
 * TypeScript interfaces derived from `contract/api_contract.json` schemas.
 * These mirror the contract exactly — field names, types, enums, and bounds
 * come from the JSON schema definitions in `contract/schemas/*`.
 * Never hand-copy field meanings; regenerate when the contract changes.
 */

export type TileId =
  | "plan_A"
  | "plan_B"
  | "plan_C"
  | "plan_D"
  | "plan_E"
  | "plan_F"
  | "plan_G"
  | "LIVE";

export type Verdict = "approved" | "vetoed";

export interface MicrogridState {
  scenario_id: string;
  tile_id: TileId;
  timestamp_sim_min: number; // int, 0..144000, monotonic since /reset
  ambient_c: number; // 15..52
  top_oil_c: number; // 25..105
  hotspot_c: number; // 30..130
  load_pu: number; // 0..1.5
  bus_voltage_pu: number; // 0.85..1.05
  tank_m: number; // 0..8
  tank_min_m: number; // 1..4
  tank_max_m: number; // 6..10
  pump_pct: number; // 0..1
  intake_restricted: boolean;
  water_pump_kw: number; // 0..35
  ev_raw_kw: number; // 0..600
  ev_throttle_pct: number; // 0..0.6
  ev_hub_kw: number; // 0..600
  cold_storage_curtailed: boolean;
  cold_storage_kw: number; // 60..120
  hospital_kw: number; // 150 (fixed)
  clinic_telecom_kw: number; // 0..80
  homes_kw: number; // 0..300
  homes_curtail_pct: number; // 0..0.5
  school_kw: number; // 0..60
  school_curtail_pct: number; // 0..0.5
  bus_demand_kw: number; // 0..1300
  solar_kw: number; // 0..300
  bess_kw: number; // -400..400
  bess_soc: number; // 0.15..0.95
  outage_active: boolean;
  gen_active: boolean;
  gen_kw: number; // 0..200
  gen_fuel_hours: number; // 0..24
  import_kw: number; // 0..1000
  line_b_pu: number; // 0..1.5
  line_c_pu: number; // 0..3
  line_b_fault: boolean;
  aging_factor: number; // 0.01..50
  verdict: Verdict;
  sim_hour: number; // 0..24 exclusive
  storm_intensity: number; // 0..1
}

export interface PlanParameters {
  bess_kw: number; // -400..400
  ev_throttle_pct: number; // 0..0.6
  cold_storage_curtailed: boolean;
  pump_pct: number; // 0..1
  homes_curtail_pct: number; // 0..0.5
  school_curtail_pct: number; // 0..0.5
  reroute_to_line_c: boolean;
}

export interface PlanResult {
  peak_hotspot_c: number;
  max_line_b_pu: number;
  max_line_c_pu: number;
  min_voltage_pu: number;
  min_tank_m: number;
  energy_not_served_kwh: number;
}

export interface PlanTimelineEntry {
  t_min: number; // 1..15
  hotspot_c: number;
  load_pu: number;
  tank_m: number;
  line_b_pu: number;
  line_c_pu: number;
}

export type PlanSource = "grid" | "llm";

export interface CandidatePlan {
  action_id: TileId;
  label: string;
  source?: PlanSource;
  parameters: PlanParameters;
  nominal_result: PlanResult;
  worst_case_result: PlanResult;
  verdict: Verdict;
  veto_reason: string | null;
  score: number; // display only, never sort on it
  timeline: PlanTimelineEntry[]; // exactly 15 entries
  final_state: MicrogridState;
}

// --- PlanTrace (contract v2.4) ---

export type TraceStage =
  | "detect"
  | "generate"
  | "simulate_nominal"
  | "simulate_worst"
  | "guardrail"
  | "rank"
  | "select"
  | "approval";

export interface PlanTraceStep {
  n: number; // 1..n
  stage: TraceStage;
  title: string; // maxLength 90
  detail: string; // maxLength 400
  elapsed_ms: number; // real backend time, excluded from replay hash
  counts: Record<string, number>; // integer counts >= 0
  highlight_action_ids: TileId[]; // plan_A..plan_G only
}

export type PlanTrace = PlanTraceStep[]; // 6..12 steps

export interface LLMPredictedMetrics {
  peak_hotspot_c: number | null;
  max_line_pu: number | null;
  min_tank_m: number | null;
}

export interface LLMBreachInfo {
  t_min: number;
  metric: string;
  value: number;
  limit: number;
}

export interface LLMSimMetrics {
  peak_hotspot_c: number;
  max_line_pu: number;
  min_tank_m: number;
  ens_kwh: number;
}

export interface LLMWorstMetrics extends LLMSimMetrics {
  verdict: Verdict;
  veto_code: string | null;
  first_breach: LLMBreachInfo | null;
}

export interface LLMProposalLedgerEntry {
  proposal_id: string;
  source: "llm";
  levers: Partial<PlanParameters> & Record<string, unknown>;
  rationale: string;
  predicted: LLMPredictedMetrics;
  bounds: {
    status: "pass" | "refused";
    reason: string | null;
  };
  dedupe: {
    status: "kept" | "duplicate";
    duplicate_of: string | null;
  } | null;
  nominal: LLMSimMetrics | null;
  worst: LLMWorstMetrics | null;
  rank: {
    rank_key: number[];
    position: number | null;
    in_top3: boolean;
  } | null;
  prediction_error: LLMPredictedMetrics | null;
}

export interface LLMEvidenceSummary {
  proposed: number;
  refused_bounds: number;
  duplicates: number;
  vetoed: number;
  approved: number;
  in_top3: number;
  mean_abs_error: LLMPredictedMetrics;
}

export interface LLMExchange {
  model: string;
  latency_ms: number;
  prompt_summary: string;
  raw_response: string;
  parse_status: string;
}

export interface LLMEvidence {
  status: string;
  summary: LLMEvidenceSummary;
  proposals: LLMProposalLedgerEntry[];
  exchange: LLMExchange;
}

export interface PlanResponse {
  replay_id: string;
  scenario_id: string;
  total_candidates_evaluated: number; // 1..500
  compute_ms: number;
  selected_action_id: TileId | null;
  selected_tile: CandidatePlan;
  requires_manager_approval: boolean;
  explanation: string;
  tiles: CandidatePlan[]; // exactly 8: [plan_A..plan_G, LIVE]
  llm_evidence?: LLMEvidence | null;
  trace: PlanTrace;
}

// --- ManagerBriefing (contract v2.3) ---

export type TriggerKind = "forecast_breach" | "event" | "manual";

export interface BriefingTrigger {
  kind: TriggerKind;
  event_id: string | null;
  text: string;
}

export interface BriefingProblem {
  summary: string;
  worst_case_peak_hotspot_c: number;
  limit_c: number;
  minutes_to_breach: number | null;
  at_risk: string[];
}

export interface BriefingOption {
  action_id: Extract<TileId, `plan_${string}`>; // plan_A..plan_G only
  label: string;
  verdict: Verdict;
  veto_code: string | null;
  energy_not_served_kwh: number;
  battery_kwh: number;
  worst_case_peak_hotspot_c: number;
  summary: string;
}

export interface BriefingDecision {
  selected_action_id: TileId | null;
  why: string[];
  rejected: { action_id: string; reason: string }[];
}

export interface BriefingStep {
  n: number; // 1..n
  text: string;
}

export type ApprovalStatus =
  | "not_required"
  | "pending"
  | "executing"
  | "approved_executed"
  | "rejected_rebrief"
  | "rejected_fallback_executed"
  | "timed_out_fallback_executed"
  | "superseded"
  | "expired";

export interface BriefingApprovalFallback {
  action_id: string | null;
  emergency_override: boolean;
  policy: string;
}

export interface BriefingApproval {
  required: boolean;
  status: ApprovalStatus;
  channels: ("dashboard" | "telegram")[];
  deadline_real_s: number | null;
  expires_at?: number | null;
  plan_id?: string | null;
  responded_by: string | null;
  fallback: BriefingApprovalFallback;
}

export interface ManagerBriefing {
  briefing_id: string; // ^[0-9a-f]{8}$
  replay_id: string;
  created_sim_min: number;
  trigger: BriefingTrigger;
  problem: BriefingProblem;
  options: BriefingOption[]; // 1..7
  decision: BriefingDecision;
  steps: BriefingStep[]; // 1..n
  approval: BriefingApproval;
  narration_source: "llm" | "template"; // "llm" text generated lazily (~4s), "template" immediate
  telegram_ok?: boolean;
  telegram_warning?: string | null;
}

// --- AgentMessage (contract v2.3) ---

export type MessageKind = "info" | "briefing" | "approval_resolved" | "auto_action" | "thinking_stage";
export type MessageSeverity = "info" | "warning" | "critical";

export interface AgentMessage {
  id: string;
  t_sim_min: number;
  kind: MessageKind;
  severity: MessageSeverity;
  text: string;
  briefing: ManagerBriefing | null;
  stage?: string;
  stage_n?: number;
  plan_id?: string;
}

// --- WebSocket state_tick payload ---

export interface StateTick {
  type: "state_tick";
  sim_running: boolean;
  sim_speed: number; // 1, 2, 5, 12, 24
  state: MicrogridState;
  agent_messages: AgentMessage[];
}

// --- WebSocket approval_update payload ---

export interface ApprovalUpdate {
  type: "approval_update";
  briefing_id: string;
  plan_id?: string | null;
  action_id: string;
  backup_plan_id?: string | null;
  status: string;
  source?: string;
  responded_by: string | null;
  message?: string | null;
  expires_at: number | null;
  rebrief_briefing_id?: string | null;
  telegram_warning?: string | null;
}

// --- Health / Integrations (Task 5H Developer page) ---

export interface HealthResponse {
  ok: boolean;
  version: string; // e.g. "2.5.0"
  contract_version: string; // e.g. "2.6.0"
  mode: "live" | "mock";
}

export interface AIModelInfo {
  id: string;
  label: string;
  family?: string;
  context_window?: number | null;
  speed?: string;
}

export interface IntegrationStatus {
  provider: string;
  ok: boolean;
  model?: string | null;
  key_configured?: boolean;
  rate_limited?: boolean;
  error_code?: number | string | null;
  error_message?: string | null;
  available_models?: AIModelInfo[];
}

export interface LlmModelsResponse {
  provider: string;
  active_model: string | null;
  ok: boolean;
  key_configured: boolean;
  source: "groq_api" | "catalog";
  models: AIModelInfo[];
}

export interface HealthIntegrationsResponse {
  llm: IntegrationStatus;
  telegram: {
    configured: boolean;
    reachable: boolean;
    enabled?: boolean;
    unlock_required?: boolean;
    polling?: boolean;
  };
}
