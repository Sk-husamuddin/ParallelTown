import { create } from "zustand";
import type {
  AgentMessage,
  ApprovalStatus,
  ApprovalUpdate,
  BriefingApproval,
  ManagerBriefing,
  MicrogridState,
  PlanResponse,
  StateTick,
} from "@/models/contract";
import type { WsStatus } from "@/api/client";
import type { AgentZoneId } from "@/scene/townLayout";

export type RouteId =
  | "playground"
  | "decision-story"
  | "agent-thinking"
  | "futures"
  | "physics-lab"
  | "audit-replay"
  | "scenarios"
  | "developer";

export interface ActiveApprovalRecord {
  briefing_id: string;
  plan_id: string | null;
  action_id: string | null;
  backup_plan_id: string | null;
  status: ApprovalStatus;
  source: string;
  responded_by: string | null;
  expires_at: number | null; // UNIX epoch seconds
  message: string | null;
  rebrief_briefing_id?: string | null;
  telegram_warning?: string | null;
}

interface AppState {
  activeRoute: RouteId;
  state: MicrogridState | null;
  plan: PlanResponse | null;
  wsConnected: boolean;
  wsStatus: WsStatus;
  simRunning: boolean;
  simSpeed: number;
  lastTickTime: number;
  selectedTileId: string | null;
  agentMessages: AgentMessage[];
  currentBriefing: ManagerBriefing | null;
  devMode: boolean;
  lastParser: "fast_path" | "llm" | "refused" | null;
  llmRateLimit: { limited: boolean; code: number | string | null; message: string | null } | null;
  telegramStatus: {
    configured: boolean;
    reachable: boolean;
    enabled: boolean;
    unlock_required: boolean;
    polling: boolean;
  } | null;
  selectedAgentFilter: AgentZoneId | null;
  cameraFocusRequest: { presetId: string; nonce: number } | null;
  approval: BriefingApproval | null;
  activeApproval: ActiveApprovalRecord | null;

  setActiveRoute: (route: RouteId) => void;
  setState: (state: MicrogridState) => void;
  setPlan: (plan: PlanResponse) => void;
  setWsConnected: (connected: boolean) => void;
  setWsStatus: (status: WsStatus) => void;
  setSimRunning: (running: boolean) => void;
  setSimSpeed: (speed: number) => void;
  setSelectedTile: (tileId: string | null) => void;
  setAgentMessages: (messages: AgentMessage[]) => void;
  addAgentMessage: (message: AgentMessage) => void;
  setBriefing: (briefing: ManagerBriefing | null) => void;
  setActiveApproval: (record: ActiveApprovalRecord | null) => void;
  handleTick: (tick: StateTick) => void;
  handleApprovalUpdate: (update: ApprovalUpdate) => void;
  setDevMode: (devMode: boolean) => void;
  setLastParser: (parser: "fast_path" | "llm" | "refused" | null) => void;
  setLlmRateLimit: (
    info: { limited: boolean; code: number | string | null; message: string | null } | null,
  ) => void;
  setTelegramStatus: (
    status: {
      configured: boolean;
      reachable: boolean;
      enabled: boolean;
      unlock_required: boolean;
      polling: boolean;
    } | null,
  ) => void;
  setSelectedAgentFilter: (agentId: AgentZoneId | null) => void;
  requestCameraFocus: (presetId: string) => void;
}

function approvalFromBriefing(b: ManagerBriefing): ActiveApprovalRecord {
  // Keep expires_at null when deferred until 8 pipeline stages + Telegram delivery finish
  const rawExpires = b.approval.expires_at ?? null;
  return {
    briefing_id: b.briefing_id,
    plan_id: b.approval.plan_id ?? b.replay_id ?? null,
    action_id: b.decision.selected_action_id ?? null,
    backup_plan_id: b.approval.fallback.action_id ?? null,
    status: b.approval.status,
    source: b.trigger.kind,
    responded_by: b.approval.responded_by,
    expires_at: rawExpires,
    message: b.problem.summary,
    telegram_warning: b.telegram_warning ?? null,
  };
}

export const useAppStore = create<AppState>((set) => ({
  activeRoute: "playground",
  state: null,
  plan: null,
  wsConnected: false,
  wsStatus: "offline",
  simRunning: true,
  simSpeed: 1, // Contract default speed stays 1x — never reset to 12x
  lastTickTime: performance.now(),
  selectedTileId: null,
  agentMessages: [],
  currentBriefing: null,
  devMode: false,
  lastParser: null,
  llmRateLimit: null,
  telegramStatus: null,
  selectedAgentFilter: null,
  cameraFocusRequest: null,
  approval: null,
  activeApproval: null,

  setActiveRoute: (activeRoute) => set({ activeRoute }),
  setState: (state) => set({ state }),
  setPlan: (plan) =>
    set((prev) => {
      const ev = plan?.llm_evidence;
      const parseStr = ev?.exchange?.parse_status ?? "";
      const hitLimit =
        ev?.status === "rate_limited" ||
        parseStr.includes("rate_limited") ||
        parseStr.includes("429") ||
        parseStr.includes("499");
      if (hitLimit) {
        const code = parseStr.includes("499") ? 499 : 429;
        return {
          plan,
          llmRateLimit: {
            limited: true,
            code,
            message:
              `LLM rate limit reached (HTTP ${code}). Today's limit has been used — please change your API key in Developer -> Groq & AI Model Integrations.`,
          },
        };
      }
      if (ev?.status === "ok") {
        return { plan, llmRateLimit: null };
      }
      return { plan, llmRateLimit: prev.llmRateLimit };
    }),
  setWsConnected: (wsConnected) => set({ wsConnected }),
  setWsStatus: (wsStatus) => set({ wsStatus }),
  setSimRunning: (simRunning) => set({ simRunning }),
  setSimSpeed: (simSpeed) => set({ simSpeed }),
  setSelectedTile: (selectedTileId) => set({ selectedTileId }),
  setAgentMessages: (agentMessages) => set({ agentMessages }),
  addAgentMessage: (message) =>
    set((state) => ({
      agentMessages: state.agentMessages.some((m) => m.id === message.id)
        ? state.agentMessages
        : [...state.agentMessages, message].slice(-120),
    })),
  setBriefing: (briefing) =>
    set((prev) => ({
      currentBriefing: briefing,
      approval: briefing ? briefing.approval : prev.approval,
      activeApproval: briefing ? approvalFromBriefing(briefing) : prev.activeApproval,
    })),
  setActiveApproval: (activeApproval) => set({ activeApproval }),
  setDevMode: (devMode: boolean) => set({ devMode }),
  setLastParser: (lastParser) => set({ lastParser }),
  setLlmRateLimit: (llmRateLimit) => set({ llmRateLimit }),
  setTelegramStatus: (telegramStatus) => set({ telegramStatus }),
  setSelectedAgentFilter: (selectedAgentFilter) => set({ selectedAgentFilter }),
  requestCameraFocus: (presetId) =>
    set((s) => ({
      cameraFocusRequest: {
        presetId,
        nonce: (s.cameraFocusRequest?.nonce ?? 0) + 1,
      },
    })),

  handleTick: (tick: StateTick) => {
    set((prev) => {
      const raw = tick as unknown as Record<string, unknown>;
      if (raw.type !== "state_tick" || !raw.state) {
        if (typeof raw.id === "string" && typeof raw.kind === "string") {
          const msg = raw as unknown as AgentMessage;
          const seen = new Set(prev.agentMessages.map((m) => m.id));
          const nextMessages = seen.has(msg.id)
            ? prev.agentMessages
            : [...prev.agentMessages, msg].slice(-120);
          const b = msg.briefing;
          if (b) {
            return {
              agentMessages: nextMessages,
              currentBriefing: b,
              approval: b.approval,
              activeApproval: approvalFromBriefing(b),
            };
          }
          return { agentMessages: nextMessages };
        }
        return {};
      }

      const incoming = tick.agent_messages ?? [];
      let nextMessages = prev.agentMessages;
      if (incoming.length > 0) {
        const seen = new Set(prev.agentMessages.map((m) => m.id));
        const added = incoming.filter((m) => !seen.has(m.id));
        if (added.length > 0) {
          nextMessages = [...prev.agentMessages, ...added].slice(-120);
        }
      }

      const incomingBriefing =
        [...incoming].reverse().find((m) => m.briefing != null)?.briefing ?? null;

      let nextBriefing = prev.currentBriefing;
      let nextApproval = prev.approval;
      let nextActiveApproval = prev.activeApproval;

      if (incomingBriefing) {
        const sameId =
          prev.activeApproval?.briefing_id === incomingBriefing.briefing_id;
        // Never overwrite an already-terminal activeApproval with an earlier snapshot of the same id
        const prevTerminal =
          sameId &&
          prev.activeApproval != null &&
          prev.activeApproval.status !== "pending";
        // Never let a background auto_no_approval_needed briefing clobber a pending manual decision
        const autoOverPending =
          !sameId &&
          prev.activeApproval?.status === "pending" &&
          incomingBriefing.approval.required === false;
        if (!prevTerminal && !autoOverPending) {
          nextBriefing = incomingBriefing;
          nextApproval = incomingBriefing.approval;
          nextActiveApproval = approvalFromBriefing(incomingBriefing);
        }
      }

      return {
        state: tick.state,
        simRunning: tick.sim_running ?? prev.simRunning,
        simSpeed: tick.sim_speed ?? prev.simSpeed,
        lastTickTime: performance.now(),
        agentMessages: nextMessages,
        currentBriefing: nextBriefing,
        approval: nextApproval,
        activeApproval: nextActiveApproval,
      };
    });
  },

  handleApprovalUpdate: (update: ApprovalUpdate) => {
    set((prev) => {
      const current = prev.activeApproval;
      const briefing = prev.currentBriefing;
      const matchesCurrent =
        (current != null && current.briefing_id === update.briefing_id) ||
        (briefing != null && briefing.briefing_id === update.briefing_id);

      // Build concise feed message for status changes (even non-current)
      let nextMessages = prev.agentMessages;
      if (
        update.status === "approved_executed" ||
        update.status === "rejected_rebrief" ||
        update.status === "timed_out_fallback_executed"
      ) {
        const text =
          update.message ??
          (update.status === "approved_executed"
            ? `Plan ${update.action_id} approved & executed`
            : update.status === "rejected_rebrief"
            ? `Plan ${update.action_id} rejected — re-briefing manager`
            : `Plan ${update.action_id} timed out — backup ${update.backup_plan_id ?? "none"} executed`);
        const msgId = `approval_${update.briefing_id}_${update.status}`;
        if (!prev.agentMessages.some((m) => m.id === msgId)) {
          const msg: AgentMessage = {
            id: msgId,
            t_sim_min: prev.state?.timestamp_sim_min ?? 0,
            kind: "approval_resolved",
            severity: update.status === "rejected_rebrief" ? "warning" : "info",
            text,
            briefing: null,
          };
          nextMessages = [...prev.agentMessages, msg].slice(-120);
        }
      }

      // Ignore state transitions for non-current briefing_ids (they still appear in feed)
      if (!matchesCurrent) {
        return { agentMessages: nextMessages };
      }

      // If superseded, hide/clear current pending approval panel unless another took over
      const nextStatus = update.status as ApprovalStatus;
      const nextActive: ActiveApprovalRecord = {
        briefing_id: update.briefing_id,
        plan_id: update.plan_id ?? current?.plan_id ?? briefing?.replay_id ?? null,
        action_id: update.action_id ?? current?.action_id ?? null,
        backup_plan_id: update.backup_plan_id ?? current?.backup_plan_id ?? null,
        status: nextStatus,
        source: update.source ?? current?.source ?? "manual_event",
        responded_by: update.responded_by ?? current?.responded_by ?? null,
        expires_at: update.expires_at ?? current?.expires_at ?? null,
        message: update.message ?? current?.message ?? null,
        rebrief_briefing_id: update.rebrief_briefing_id ?? current?.rebrief_briefing_id ?? null,
        telegram_warning:
          update.telegram_warning !== undefined
            ? update.telegram_warning
            : (current?.telegram_warning ?? null),
      };

      const nextBriefing =
        briefing && briefing.briefing_id === update.briefing_id
          ? {
              ...briefing,
              approval: {
                ...briefing.approval,
                status: nextStatus,
                responded_by: nextActive.responded_by,
                expires_at: nextActive.expires_at,
                deadline_real_s:
                  nextStatus === "pending" && nextActive.expires_at
                    ? Math.max(0, nextActive.expires_at - Date.now() / 1000)
                    : null,
              },
            }
          : briefing;

      return {
        agentMessages: nextMessages,
        activeApproval: nextStatus === "superseded" ? null : nextActive,
        currentBriefing: nextStatus === "superseded" ? null : nextBriefing,
        approval: nextStatus === "superseded" ? null : (nextBriefing?.approval ?? prev.approval),
      };
    });
  },
}));
