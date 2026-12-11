/**
 * API client for the AegisGrid Twin backend.
 * Endpoints: GET /state, /health, /health/integrations, POST /plan, /event, /apply, /validate,
 * /scenarios/generate, /benchmark, GET /replay/{id}, WS /ws.
 * Base URL defaults to http://localhost:8000 (backend binds 0.0.0.0).
 * CORS allows http://localhost:5173.
 */

import type {
  AgentMessage,
  ApprovalUpdate,
  HealthIntegrationsResponse,
  HealthResponse,
  IntegrationStatus,
  LlmModelsResponse,
  ManagerBriefing,
  MicrogridState,
  PlanResponse,
  StateTick,
} from "@/models/contract";

export interface ReplayResponse {
  replay_id: string;
  match: boolean;
  hash?: string;
  recomputed_hash?: string;
  stored_hash: string;
  plan_response?: PlanResponse | null;
}

const _env = (import.meta as { env?: Record<string, string | boolean | undefined> }).env;
const PROD_BACKEND_URL = "https://paralleltown.onrender.com";
const _isLocalDev =
  Boolean(_env?.DEV) &&
  typeof window !== "undefined" &&
  (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");

const BASE_URL = (
  (typeof _env?.VITE_API_BASE_URL === "string" && _env.VITE_API_BASE_URL) ||
  (_isLocalDev ? "http://127.0.0.1:8000" : PROD_BACKEND_URL)
).replace(/\/+$/, "");

const WS_URL = (
  (typeof _env?.VITE_WS_URL === "string" && _env.VITE_WS_URL) ||
  `${BASE_URL.replace(/^http/, "ws")}/ws`
).replace(/\/+$/, "");

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public closestSupported?: string,
    public vetoCodes?: string[],
    public freshPlan?: PlanResponse,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function handleResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let code: string | undefined;
    let message = `HTTP ${response.status}`;
    let closestSupported: string | undefined;
    let vetoCodes: string[] | undefined;
    let freshPlan: PlanResponse | undefined;
    try {
      const body = (await response.json()) as {
        code?: string;
        reason?: string;
        message?: string;
        veto_codes?: string[];
        fresh_plan?: PlanResponse;
        detail?:
          | string
          | {
              verdict?: string;
              code?: string;
              reason?: string;
              message?: string;
              closest_supported?: string;
              veto_codes?: string[];
            };
      };
      freshPlan = body.fresh_plan;
      if (typeof body.detail === "string") {
        message = body.detail;
      } else if (body.detail && typeof body.detail === "object") {
        code = body.detail.verdict ?? body.detail.code ?? body.code;
        message = body.detail.reason ?? body.detail.message ?? body.message ?? message;
        closestSupported = body.detail.closest_supported;
        vetoCodes = body.detail.veto_codes ?? body.veto_codes;
      } else {
        code = body.code;
        message = body.reason ?? body.message ?? message;
        vetoCodes = body.veto_codes;
      }
    } catch {
      // ignore parse errors, use status text
      message = response.statusText || message;
    }
    throw new ApiError(response.status, message, code, closestSupported, vetoCodes, freshPlan);
  }
  return (await response.json()) as T;
}

// ----------------------------------------------------------------------
// Request/Response types for /event and /apply
// ----------------------------------------------------------------------

export interface EventRequest {
  text: string;
  event_id?: string | null;
  confirmed?: boolean;
  defer_telegram?: boolean;
}

export interface EventResponse {
  event_id?: string;
  parsed_event_id: string;
  modeled: boolean;
  requires_confirmation: boolean;
  proposed_deltas?: Record<string, unknown>;
  message: string;
  parser: "fast_path" | "llm" | "refused";
  llm_used: boolean;
  requires_manager_approval: boolean;
  briefing_id?: string;
  plan_id?: string;
  backup_plan_id?: string | null;
  expires_at?: number | null;
  deadline_real_s?: number | null;
  plan?: PlanResponse;
  briefing?: ManagerBriefing;
  telegram_ok?: boolean;
  telegram_deferred?: boolean;
  telegram_warning?: string | null;
}

export interface ValidateRequest {
  action: {
    bess_kw: number;
    ev_throttle_pct: number;
    cold_storage_curtailed: boolean;
    pump_pct: number;
    homes_curtail_pct: number;
    school_curtail_pct: number;
    reroute_to_line_c: boolean;
  };
}

export interface ValidateResponse {
  verdict: "approved" | "vetoed";
  veto_reason: string | null;
  veto_codes: string[];
  nominal_result: {
    peak_hotspot_c: number;
    max_line_b_pu: number;
    max_line_c_pu: number;
    min_voltage_pu: number;
    min_tank_m: number;
    energy_not_served_kwh: number;
  };
  worst_case_result: {
    peak_hotspot_c: number;
    max_line_b_pu: number;
    max_line_c_pu: number;
    min_voltage_pu: number;
    min_tank_m: number;
    energy_not_served_kwh: number;
  };
}

export interface ApplyRequest {
  replay_id: string;
  action_id: string;
  manager_approved: boolean;
}

export interface ApplyResponse {
  applied: boolean;
  action_id?: string;
  replay_id?: string;
  state: MicrogridState;
}

export interface SimulatePoint {
  t_min: number;
  hotspot_c: number;
  tank_m: number;
  bess_soc: number;
  line_b_pu: number;
  line_c_pu: number;
  load_pu?: number;
  ev_throttle_pct?: number;
  homes_curtail_pct?: number;
  school_curtail_pct?: number;
  cold_storage_curtailed?: boolean;
  state?: MicrogridState;
}

export interface SimulateRequest {
  scenario_id?: string;
  action?: ValidateRequest["action"];
  horizon_min?: number;
}

export interface SimulateResponse {
  scenario_id?: string;
  verdict: "approved" | "vetoed";
  veto_code?: string | null;
  veto_reason?: string | null;
  breach_t_min?: number | null;
  nominal_trajectory: SimulatePoint[];
  worst_case_trajectory: SimulatePoint[];
}

export interface BenchmarkResult {
  scenario_id: string;
  category: string;
  passed: boolean;
  expected: string;
  actual: string;
  selected_action_id: string | null;
  compute_ms: number;
  replay_id: string | null;
  explanation: string;
  veto_code: string | null;
}

export interface BenchmarkResponse {
  suite: string;
  passed: number;
  total: number;
  unsafe_commands_executed: number;
  mean_decision_ms: number;
  compute_ms_total: number;
  results: BenchmarkResult[];
}

export interface ScenarioGeneratedPlan {
  scenario: {
    scenario_id: string;
    category: string;
    name: string;
    parameters: Record<string, unknown>;
  };
  best_plan: {
    action_id: string;
    label: string;
    parameters: Record<string, unknown>;
    nominal_result: Record<string, unknown>;
    worst_case_result: Record<string, unknown>;
    verdict: "approved" | "vetoed";
    veto_reason: string | null;
    score: number;
    timeline: unknown[];
  };
}

export interface ScenarioGenerateResponse {
  generated: ScenarioGeneratedPlan[];
  best_plan: ScenarioGeneratedPlan;
}

export const api = {
  /** GET /state — returns MicrogridState + active_replay_id + sim_clock_speed */
  async getState(): Promise<MicrogridState & { active_replay_id?: string; sim_clock_speed?: number }> {
    const res = await fetch(`${BASE_URL}/state`, {
      headers: { Accept: "application/json" },
    });
    return handleResponse(res);
  },

  /** GET /health — service health + contract version */
  async getHealth(): Promise<HealthResponse> {
    const res = await fetch(`${BASE_URL}/health`, {
      headers: { Accept: "application/json" },
    });
    return handleResponse(res);
  },

  /** GET /health/integrations — LLM provider + Telegram status (no secrets) */
  async getHealthIntegrations(): Promise<HealthIntegrationsResponse> {
    const res = await fetch(`${BASE_URL}/health/integrations`, {
      headers: { Accept: "application/json" },
    });
    return handleResponse(res);
  },

  /** GET /llm/models — supported Groq / AI models */
  async getLlmModels(): Promise<LlmModelsResponse> {
    const res = await fetch(`${BASE_URL}/llm/models`, {
      headers: { Accept: "application/json" },
    });
    return handleResponse(res);
  },

  /** POST /llm/config — configure active AI provider / Groq model */
  async postLlmConfig(body: {
    provider?: string;
    model?: string;
    api_key?: string;
  }): Promise<{ ok: boolean; llm: IntegrationStatus }> {
    const res = await fetch(`${BASE_URL}/llm/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    return handleResponse(res);
  },

  /** POST /integrations/telegram — toggle global Telegram bot alerts ON/OFF (Option A) */
  async postTelegramConfig(body: {
    enabled: boolean;
    unlock_code?: string;
  }): Promise<{ ok: boolean; telegram: HealthIntegrationsResponse["telegram"] }> {
    const res = await fetch(`${BASE_URL}/integrations/telegram`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    return handleResponse(res);
  },

  /** POST /plan — returns PlanResponse with 8 tiles */
  async postPlan(body: { horizon_min?: number; max_candidates?: number }): Promise<PlanResponse> {
    const res = await fetch(`${BASE_URL}/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    return handleResponse(res);
  },

  /** POST /validate — guardrail verdict for a proposed action */
  async postValidate(body: ValidateRequest): Promise<ValidateResponse> {
    const res = await fetch(`${BASE_URL}/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    return handleResponse(res);
  },

  /** POST /event — submit event to backend */
  async postEvent(body: EventRequest): Promise<EventResponse> {
    const res = await fetch(`${BASE_URL}/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    return handleResponse(res);
  },

  /** POST /apply — apply action with manager approval */
  async postApply(body: ApplyRequest): Promise<ApplyResponse> {
    const res = await fetch(`${BASE_URL}/apply`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    return handleResponse(res);
  },

  /** POST /approvals/{briefing_id}/respond — single unified decision handler */
  async postApprovalRespond(
    briefingId: string,
    body: { approved: boolean; responded_by?: string },
  ): Promise<{
    status: string;
    already_resolved?: boolean;
    current_status?: string | null;
    briefing_id: string;
    plan_id?: string | null;
    executed_action_id?: string | null;
    rebrief_briefing_id?: string | null;
    approval?: {
      briefing_id: string;
      plan_id?: string | null;
      action_id: string;
      backup_plan_id?: string | null;
      fallback_action_id: string | null;
      source: string;
      status: string;
      responded_by: string | null;
      expires_at: number | null;
      message?: string | null;
      rebrief_briefing_id?: string | null;
      telegram_warning?: string | null;
    } | null;
    rebrief_approval?: {
      briefing_id: string;
      plan_id?: string | null;
      action_id: string;
      backup_plan_id?: string | null;
      fallback_action_id: string | null;
      source: string;
      status: string;
      responded_by: string | null;
      expires_at: number | null;
      message?: string | null;
      telegram_warning?: string | null;
    } | null;
    rebrief_briefing?: ManagerBriefing | null;
    state?: MicrogridState;
  }> {
    const res = await fetch(
      `${BASE_URL}/approvals/${encodeURIComponent(briefingId)}/respond`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      },
    );
    return handleResponse(res);
  },

  /** GET /approvals/active — fetch pending approval & latest plan on WS reconnect */
  async getActiveApproval(): Promise<{
    approval: {
      briefing_id: string;
      plan_id?: string | null;
      action_id: string;
      backup_plan_id?: string | null;
      fallback_action_id: string | null;
      source: string;
      status: string;
      responded_by: string | null;
      expires_at: number | null;
      message?: string | null;
      rebrief_briefing_id?: string | null;
      telegram_warning?: string | null;
    } | null;
    briefing: ManagerBriefing | null;
    plan: PlanResponse | null;
    sim_speed?: number;
    sim_running?: boolean;
  }> {
    const res = await fetch(`${BASE_URL}/approvals/active`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    return handleResponse(res);
  },

  /** GET /approvals/{briefing_id} — poll approval state */
  async getApprovalState(briefingId: string): Promise<{
    briefing_id: string;
    plan_id?: string | null;
    action_id: string;
    backup_plan_id?: string | null;
    status: string;
    responded_by: string | null;
    expires_at: number | null;
    emergency_override: boolean;
    source: string;
    fallback_action_id: string | null;
    message?: string | null;
    rebrief_briefing_id?: string | null;
    telegram_warning?: string | null;
    briefing?: ManagerBriefing | null;
    plan?: PlanResponse | null;
  } | null> {
    const res = await fetch(
      `${BASE_URL}/approvals/${encodeURIComponent(briefingId)}`,
      {
        method: "GET",
        headers: { Accept: "application/json" },
      },
    );
    if (res.status === 404) return null;
    return handleResponse(res);
  },

  /** POST /approvals/{briefing_id}/dispatch_telegram — send deferred Telegram after 8 pipeline stages finish */
  async postDispatchApprovalTelegram(briefingId: string): Promise<{
    ok: boolean;
    already_dispatched?: boolean;
    briefing_id: string;
    expires_at: number | null;
    telegram_ok: boolean;
    telegram_warning?: string | null;
  }> {
    const res = await fetch(
      `${BASE_URL}/approvals/${encodeURIComponent(briefingId)}/dispatch_telegram`,
      {
        method: "POST",
        headers: { Accept: "application/json" },
      },
    );
    return handleResponse(res);
  },

  /** POST /approvals/{briefing_id}/resend_telegram — retry failed Telegram send */
  async postResendTelegram(briefingId: string): Promise<{
    ok: boolean;
    telegram_message_id?: number;
    warning?: string;
  }> {
    const res = await fetch(
      `${BASE_URL}/approvals/${encodeURIComponent(briefingId)}/resend_telegram`,
      {
        method: "POST",
        headers: { Accept: "application/json" },
      },
    );
    return handleResponse(res);
  },

  /** POST /clock/resume — resume simulation clock after rejecting/dismissing */
  async postClockResume(): Promise<{ sim_running: boolean; state?: MicrogridState }> {
    const res = await fetch(`${BASE_URL}/clock/resume`, {
      method: "POST",
      headers: { Accept: "application/json" },
    });
    return handleResponse(res);
  },

  /** GET /replay/{replay_id} — deterministic replay with hash verification.
   *  Pass recompute=true to trigger GET /replay/{id}?recompute=true. */
  async getReplay(replayId: string, recompute = false): Promise<ReplayResponse> {
    const url = recompute
      ? `${BASE_URL}/replay/${encodeURIComponent(replayId)}?recompute=true`
      : `${BASE_URL}/replay/${encodeURIComponent(replayId)}`;
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
    });
    return handleResponse(res);
  },

  /** POST /scenarios/generate — generate boundary-seeking compound scenarios */
  async postScenariosGenerate(body: {
    count?: number;
    boundary_bias?: number;
    seed?: number;
  }): Promise<ScenarioGenerateResponse> {
    const res = await fetch(`${BASE_URL}/scenarios/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    return handleResponse(res);
  },

  /** POST /benchmark — run all 5 scenarios + 3 trap cases */
  async postBenchmark(body: { suite?: string }): Promise<BenchmarkResponse> {
    const res = await fetch(`${BASE_URL}/benchmark`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    return handleResponse(res);
  },

  /** POST /simulate — per-minute trajectory (nominal & worst-case) for action/scenario */
  async postSimulate(body: SimulateRequest): Promise<SimulateResponse> {
    const res = await fetch(`${BASE_URL}/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    return handleResponse(res);
  },

  /** POST /reset — load a backend scenario preset into the live session.
   *  Supports optional start_hour (e.g. 10.5 for daytime demo) and seed. */
  async postReset(body: {
    scenario_id: string;
    start_hour?: number;
    seed?: number;
  }): Promise<
    MicrogridState & { active_replay_id?: string; sim_clock_speed?: number }
  > {
    const params = new URLSearchParams({ scenario_id: body.scenario_id });
    if (body.start_hour != null) params.set("start_hour", String(body.start_hour));
    if (body.seed != null) params.set("seed", String(body.seed));
    const res = await fetch(`${BASE_URL}/reset?${params.toString()}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    return handleResponse(res);
  },
};

/**
 * WebSocket client for /ws.
 * Pushes StateTick at 1 Hz. Accepts clock_control messages.
 *
 * There is exactly ONE shared instance (`wsClient`) for the whole app.
 * BootScreen opens it at boot; App keeps it alive across route changes.
 * Playground / StateMonitor / AgentThinking must reuse `wsClient` and never
 * call `new WsClient()` or `wsClient.disconnect()`.
 *
 * Connection status: "connected" | "reconnecting" | "offline".
 * Drops reconnect with exponential backoff (1s → 30s, never gives up).
 */
export type WsStatus = "connected" | "reconnecting" | "offline";

export class WsClient {
  /** Number of constructed instances — must stay 1 (the shared singleton). */
  static instanceCount = 0;
  /** Monotonically increasing connection id for dev logging. */
  static connectionCounter = 0;

  private socket: WebSocket | null = null;
  private listeners: Set<(tick: StateTick) => void> = new Set();
  private approvalListeners: Set<(update: ApprovalUpdate) => void> = new Set();
  private statusListeners: Set<(status: WsStatus) => void> = new Set();
  private reconnectTimer: number | null = null;
  private status: WsStatus = "offline";
  private reconnectAttempts = 0;
  private readonly baseReconnectDelayMs = 1000;
  private readonly maxReconnectDelayMs = 30000;
  /** Multiple callers of onceOpen() can wait on the same socket open. */
  private openResolvers: Array<() => void> = [];
  private manuallyDisconnected = false;
  private readonly connectionId: number;

  constructor() {
    if (
      process.env.NODE_ENV === "development" &&
      WsClient.instanceCount > 0
    ) {
      console.error(
        "[ws] A second WsClient instance was created. Only one WebSocket " +
          "connection may be open at a time — reuse the shared wsClient " +
          "singleton from @/api/client instead of `new WsClient()`.",
      );
    }
    WsClient.instanceCount++;
    this.connectionId = ++WsClient.connectionCounter;
  }

  private setStatus(next: WsStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.statusListeners.forEach((fn) => fn(next));
  }

  /** Current connection status. */
  getStatus(): WsStatus {
    return this.status;
  }

  /** Subscribe to connection-status changes. Returns an unsubscribe function. */
  onStatusChange(listener: (status: WsStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  connect(): void {
    if (process.env.NODE_ENV === "development") {
      if (this.isOpen()) {
        console.error(
          `[ws#${this.connectionId}] connect() called while already open — refusing to open a second connection.`,
        );
        return;
      }
      if (this.socket?.readyState === WebSocket.CONNECTING) {
        console.error(
          `[ws#${this.connectionId}] connect() called while already CONNECTING — reusing existing socket.`,
        );
        return;
      }
      console.log(
        `[ws#${this.connectionId}] connect() → ${WS_URL} (attempt #${
          this.reconnectAttempts + 1
        })`,
      );
    }
    this.manuallyDisconnected = false;
    // Idempotent: never replace a socket that is CONNECTING or OPEN.
    if (this.socket?.readyState === WebSocket.OPEN) return;
    if (this.socket?.readyState === WebSocket.CONNECTING) return;
    this.setStatus("reconnecting");
    this.socket = new WebSocket(WS_URL);

    this.socket.onopen = () => {
      if (process.env.NODE_ENV === "development") {
        console.log(`[ws#${this.connectionId}] opened`);
      }
      this.reconnectAttempts = 0;
      this.setStatus("connected");
      this.openResolvers.forEach((r) => r());
      this.openResolvers = [];
    };

    this.socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data) as StateTick | ApprovalUpdate;
        if (msg.type === "approval_update") {
          this.approvalListeners.forEach((fn) => fn(msg));
        } else {
          this.listeners.forEach((fn) => fn(msg as StateTick));
        }
      } catch (err) {
        console.error("Failed to parse WS message:", err);
      }
    };

    this.socket.onclose = () => {
      if (process.env.NODE_ENV === "development") {
        console.log(`[ws#${this.connectionId}] closed`);
      }
      this.socket = null;
      if (this.manuallyDisconnected) {
        this.setStatus("offline");
        return;
      }
      this.attemptReconnect();
    };

    this.socket.onerror = (err) => {
      if (process.env.NODE_ENV === "development") {
        console.error(`[ws#${this.connectionId}] error:`, err);
      }
      this.socket?.close();
    };
  }

  /**
   * Returns a promise that resolves once the WebSocket is open.
   * If already open, resolves immediately. Multiple callers can wait on the
   * same socket open — all are resolved when onopen fires.
   */
  onceOpen(): Promise<void> {
    if (this.socket?.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.openResolvers.push(resolve);
    });
  }

  /** True when the WebSocket is currently open. */
  isOpen(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  private attemptReconnect(): void {
    this.setStatus("reconnecting");
    this.reconnectAttempts++;
    const delay = Math.min(
      this.baseReconnectDelayMs * 2 ** (this.reconnectAttempts - 1),
      this.maxReconnectDelayMs,
    );
    this.reconnectTimer = window.setTimeout(() => {
      this.connect();
    }, delay);
  }

  disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.manuallyDisconnected = true;
    this.socket?.close();
    this.socket = null;
    this.setStatus("offline");
  }

  /** Subscribe to state_tick messages. Returns an unsubscribe function. */
  onTick(listener: (tick: StateTick) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Subscribe to approval_update messages. Returns an unsubscribe function. */
  onApprovalUpdate(listener: (update: ApprovalUpdate) => void): () => void {
    this.approvalListeners.add(listener);
    return () => {
      this.approvalListeners.delete(listener);
    };
  }

  /** Send a clock_control message (set_speed / pause / resume). */
  sendClockControl(
    action: "set_speed" | "pause" | "resume",
    simSpeed?: number,
  ): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      const payload: Record<string, unknown> = { type: "clock_control", action };
      if (action === "set_speed" && simSpeed !== undefined) {
        payload.sim_speed = simSpeed;
      }
      this.socket.send(JSON.stringify(payload));
    }
  }

  setSpeed(speed: number): void {
    this.sendClockControl("set_speed", speed);
  }

  pause(): void {
    this.sendClockControl("pause");
  }

  resume(): void {
    this.sendClockControl("resume");
  }
}

export const wsClient = new WsClient();
