/**
 * Playground route — matches Stitch 01_playground & 02_briefing_decision_states.
 *
 * - Center workspace (#F4F4F0 canvas):
 *     - Camera focus chips strip (Transformer..Cold Storage + Reset view)
 *     - Dark framed 3D R3F LiveScene (#141619 + 1px #111111 border)
 *     - Bottom event prompt + hazard preset chips bar (Heatwave, Storm, Blackout, Line B fault)
 * - Right inspector drawer (380-400px white #FFFFFF panel):
 *     - Parser / Scenario status strip
 *     - Manager Briefing & Decision (STANDBY / RECOMMENDED / APPROVAL / APPLIED / STALE / ERROR)
 *     - Agent Message Feed with 3D AI agent zone filter
 *
 * Preserves all existing store bindings, WS handlers, STALE_PLAN recovery,
 * and safe Reject backup logic.
 */

import { useEffect, useState, useCallback, useRef } from "react";
import { api, ApiError, wsClient } from "@/api/client";
import { useAppStore } from "@/state/store";
import { useFlowStore } from "@/state/flowStore";
import { LiveScene } from "@/components/LiveScene";
import { AGENT_NODES } from "@/scene/AgentNodes";
import { ASSET_FOCUS_PRESETS } from "@/scene/cameraPresets";
import { ThinkingPanel } from "@/components/Flow/ThinkingPanel";
import { RevealOverlay } from "@/components/Flow/RevealOverlay";
import { PreviewCard } from "@/components/Flow/PreviewCard";
import {
  explainVeto,
  formatScenarioName,
  pickAlternativeFallback,
  tileRequiresApproval,
} from "@/utils/terminology";
import type { HealthIntegrationsResponse, TileId } from "@/models/contract";

const PRESETS: { label: string; text: string }[] = [
  { label: "Heatwave", text: "heatwave" },
  { label: "Storm", text: "storm" },
  { label: "Blackout", text: "blackout" },
  { label: "Line B fault", text: "line_b fault" },
];

export function Playground() {
  const {
    state: liveState,
    wsStatus,
    simSpeed,
    simRunning,
    agentMessages,
    currentBriefing,
    appPlan,
    activeApproval,
    lastParser,
    llmRateLimit,
    telegramStatus,
    selectedAgentFilter,
    setState: setLiveState,
    setPlan: setAppPlan,
    setBriefing,
    setActiveApproval,
    addAgentMessage,
    setLastParser,
    setLlmRateLimit,
    setTelegramStatus,
    setSelectedAgentFilter,
    requestCameraFocus,
    handleApprovalUpdate,
    setActiveRoute,
  } = useAppStore((s) => ({
    state: s.state,
    wsStatus: s.wsStatus,
    simSpeed: s.simSpeed,
    simRunning: s.simRunning,
    agentMessages: s.agentMessages,
    currentBriefing: s.currentBriefing,
    appPlan: s.plan,
    activeApproval: s.activeApproval,
    lastParser: s.lastParser,
    llmRateLimit: s.llmRateLimit,
    telegramStatus: s.telegramStatus,
    selectedAgentFilter: s.selectedAgentFilter,
    setState: s.setState,
    setPlan: s.setPlan,
    setBriefing: s.setBriefing,
    setActiveApproval: s.setActiveApproval,
    addAgentMessage: s.addAgentMessage,
    setLastParser: s.setLastParser,
    setLlmRateLimit: s.setLlmRateLimit,
    setTelegramStatus: s.setTelegramStatus,
    setSelectedAgentFilter: s.setSelectedAgentFilter,
    requestCameraFocus: s.requestCameraFocus,
    handleApprovalUpdate: s.handleApprovalUpdate,
    setActiveRoute: s.setActiveRoute,
  }));

  const flow = useFlowStore((s) => ({
    status: s.status,
    pendingEvent: s.pendingEvent,
    eventResponse: s.eventResponse,
    plan: s.plan,
    planSimMin: s.planSimMin,
    briefing: s.briefing,
    replayId: s.replayId,
    hashVerified: s.hashVerified,
    approvalDeadlineMs: s.approvalDeadlineMs,
    setIdle: s.setIdle,
    setPreview: s.setPreview,
    setConfirmed: s.setConfirmed,
    setThinking: s.setThinking,
    setRevealComplete: s.setRevealComplete,
    selectCandidateAction: s.selectCandidateAction,
    adoptFreshPlan: s.adoptFreshPlan,
    setApplied: s.setApplied,
    addToHistory: s.addToHistory,
  }));

  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [integrations, setIntegrations] =
    useState<HealthIntegrationsResponse | null>(null);
  const [approvalSubmitting, setApprovalSubmitting] = useState(false);
  const [resendingTelegram, setResendingTelegram] = useState(false);
  const [dispatchingTelegram, setDispatchingTelegram] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [showTgUnlock, setShowTgUnlock] = useState(false);
  const [tgUnlockCode, setTgUnlockCode] = useState("");
  const [tgToggling, setTgToggling] = useState(false);
  const [tgError, setTgError] = useState<string | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [activeCameraPreset, setActiveCameraPreset] = useState<string>("town");
  const [nowMs, setNowMs] = useState(() => Date.now());
  const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const dispatchedBidRef = useRef<Set<string>>(new Set());

  const normalizeTg = (tg: HealthIntegrationsResponse["telegram"]) => ({
    configured: Boolean(tg.configured),
    reachable: Boolean(tg.reachable),
    enabled: Boolean(tg.enabled),
    unlock_required: Boolean(tg.unlock_required),
    polling: Boolean(tg.polling),
  });

  useEffect(() => {
    let cancelled = false;
    api
      .getHealthIntegrations()
      .then((res) => {
        if (!cancelled) {
          setIntegrations(res);
          setTelegramStatus(normalizeTg(res.telegram));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [setTelegramStatus]);

  const tgStatus = telegramStatus ?? integrations?.telegram ?? null;
  const tgConfigured = tgStatus?.configured ?? false;
  const tgEnabled = Boolean(tgStatus?.enabled);
  const tgUnlockRequired = Boolean(tgStatus?.unlock_required);

  const handleToggleTelegramStrip = async (targetEnabled: boolean) => {
    setTgError(null);
    if (targetEnabled && tgUnlockRequired && !showTgUnlock && !tgUnlockCode.trim()) {
      setShowTgUnlock(true);
      return;
    }
    setTgToggling(true);
    try {
      const res = await api.postTelegramConfig({
        enabled: targetEnabled,
        ...(targetEnabled && tgUnlockCode.trim()
          ? { unlock_code: tgUnlockCode.trim() }
          : {}),
      });
      setTelegramStatus(normalizeTg(res.telegram));
      setIntegrations((prev) =>
        prev ? { ...prev, telegram: res.telegram } : prev,
      );
      setShowTgUnlock(false);
      setTgUnlockCode("");
    } catch (err) {
      setTgError(
        err instanceof Error ? err.message : "Unable to update Telegram switch",
      );
    } finally {
      setTgToggling(false);
    }
  };

  // Cleanup polling interval on unmount
  useEffect(() => {
    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
    };
  }, []);

  const handleCameraPresetClick = (presetId: string) => {
    setActiveCameraPreset(presetId);
    requestCameraFocus(presetId);
  };

  const submitEventPreview = useCallback(
    async (textToSubmit: string) => {
      const trimmed = textToSubmit.trim();
      if (!trimmed || submitting) return;
      setSubmitting(true);
      setError(null);
      setConfirmError(null);
      setDecisionError(null);
      try {
        // Stage 1: parse event + propose deltas, no approval yet.
        const res = await api.postEvent({
          text: trimmed,
          event_id: undefined,
          confirmed: false,
        });
        setLastParser(res.parser);
        api
          .getHealthIntegrations()
          .then((h) => {
            setIntegrations(h);
            if (h.llm?.rate_limited) {
              setLlmRateLimit({
                limited: true,
                code: h.llm.error_code ?? 429,
                message: h.llm.error_message ?? "Daily API limit reached.",
              });
            }
          })
          .catch(() => {});
        flow.setPreview(
          { text: trimmed, event_id: null },
          {
            parsed_event_id: res.parsed_event_id,
            modeled: res.modeled,
            message: res.message,
            proposed_deltas: res.proposed_deltas,
            parser: res.parser,
            llm_used: res.llm_used,
          },
        );
      } catch (err) {
        if (err instanceof ApiError && err.status === 422) {
          setLastParser("refused");
          flow.setPreview(
            { text: trimmed, event_id: null },
            {
              parsed_event_id: "",
              modeled: false,
              message: err.message,
              proposed_deltas: undefined,
              parser: "refused",
              llm_used: false,
              closest_supported: err.closestSupported,
            },
          );
        } else {
          setError(err instanceof Error ? err.message : "Failed to parse event");
        }
      } finally {
        setSubmitting(false);
      }
    },
    [flow, setLastParser, submitting],
  );

  const handlePresetClick = useCallback(
    (text: string) => {
      setPrompt(text);
      void submitEventPreview(text);
    },
    [submitEventPreview],
  );

  const handleSend = useCallback(() => {
    void submitEventPreview(prompt);
  }, [prompt, submitEventPreview]);

  const handleConfirm = async () => {
    if (!flow.pendingEvent || submitting) return;
    setSubmitting(true);
    setError(null);
    setConfirmError(null);
    setDecisionError(null);
    try {
      const evRes = await api.postEvent({
        text: flow.pendingEvent.text,
        event_id: flow.pendingEvent.event_id,
        confirmed: true,
        defer_telegram: true,
      });

      // Clear input & IMMEDIATELY transition from PREVIEW → THINKING (8 stages → 8 simulation tiles → DECISION)
      setPrompt("");

      if (evRes.briefing) {
        setBriefing(evRes.briefing);
      }
      if (evRes.plan) {
        setAppPlan(evRes.plan);
      }
      useFlowStore.setState({
        status: evRes.plan ? "REVEAL" : "IDLE",
        pendingEvent: null,
        plan: evRes.plan ?? null,
        briefing: evRes.briefing ?? null,
        planSimMin: liveState?.timestamp_sim_min ?? null,
        tracePlaying: false,
        eventResponse: {
          parsed_event_id: evRes.parsed_event_id,
          modeled: evRes.modeled,
          message: evRes.message,
          proposed_deltas: evRes.proposed_deltas,
          parser: evRes.parser,
          llm_used: evRes.llm_used,
        },
      });

      if (evRes.briefing_id) {
        const nextStatus: import("@/models/contract").ApprovalStatus =
          (evRes.briefing?.approval?.status as import("@/models/contract").ApprovalStatus | undefined) ??
          (evRes.requires_manager_approval ? "pending" : "not_required");
        // Keep expires_at null when deferred so 90s timer starts ONLY in Stage 7 / post-pipeline
        const expiresAt = evRes.expires_at ?? null;
        setActiveApproval({
          briefing_id: evRes.briefing_id,
          plan_id: evRes.plan_id ?? evRes.briefing?.replay_id ?? null,
          action_id:
            evRes.briefing?.decision.selected_action_id ??
            evRes.plan?.selected_action_id ??
            null,
          backup_plan_id:
            evRes.backup_plan_id ??
            evRes.briefing?.approval.fallback.action_id ??
            null,
          status: nextStatus,
          source: "manual_event",
          responded_by: null,
          expires_at: expiresAt,
          message: evRes.briefing?.problem.summary ?? evRes.message,
          telegram_warning: evRes.telegram_warning ?? null,
        });
      }

      if (!evRes.plan) {
        setActiveRoute("decision-story");
      }

      addAgentMessage({
        id: `usr_evt_${Date.now()}`,
        t_sim_min: liveState?.timestamp_sim_min ?? 0,
        kind: "info",
        severity: "info",
        text: `Event confirmed: ${evRes.parsed_event_id} (${evRes.plan_id ?? ""}) — ${evRes.message}`,
        briefing: null,
      });
      api
        .getHealthIntegrations()
        .then((h) => {
          setIntegrations(h);
          if (h.llm?.rate_limited) {
            setLlmRateLimit({
              limited: true,
              code: h.llm.error_code ?? 429,
              message: h.llm.error_message ?? "Daily API limit reached.",
            });
          }
        })
        .catch(() => {});
    } catch (err) {
      // Keep dialog open with inline error and re-enabled buttons
      setConfirmError(
        err instanceof Error ? err.message : "Failed to confirm grid event",
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleEdit = () => {
    flow.setIdle();
    setConfirmError(null);
    setError(null);
  };

  const handleCancel = () => {
    flow.setIdle();
    setConfirmError(null);
    setError(null);
  };

  const handleRevealComplete = () => {
    useFlowStore.setState({ status: "IDLE" });
    setActiveRoute("decision-story");
  };

  const handleBackToLive = () => {
    setDecisionError(null);
    flow.setIdle();
    if (!simRunning) {
      wsClient.resume();
    }
  };

  const handleBaselineReset = async () => {
    if (resetting) return;
    setResetting(true);
    setError(null);
    setDecisionError(null);
    setConfirmError(null);
    try {
      const fresh = await api.postReset({
        scenario_id: "baseline",
        start_hour: 10.5,
        seed: 42,
      });
      setLiveState(fresh);
      setActiveApproval(null);
      setBriefing(null);
      useAppStore.setState({ plan: null });
      useFlowStore.setState({ briefing: null });
      flow.setIdle();
      setPrompt("");
      setActiveCameraPreset("town");
      requestCameraFocus("town");
      wsClient.resume();
      addAgentMessage({
        id: `reset_${Date.now()}`,
        t_sim_min: fresh.timestamp_sim_min ?? 0,
        kind: "info",
        severity: "info",
        text: "Town reset to Normal Day (10:30 AM) baseline.",
        briefing: null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset scenario");
    } finally {
      setResetting(false);
    }
  };

  // Single unified approval state from store (fallback to latest briefing)
  const activeBriefing = flow.briefing ?? currentBriefing;
  const activePlan = flow.plan ?? appPlan;
  const currentApproval = activeApproval;
  const currentStatus = currentApproval?.status ?? activeBriefing?.approval.status ?? null;
  const isPendingApproval = currentStatus === "pending";
  const selectedActionId =
    currentApproval?.action_id ??
    activeBriefing?.decision.selected_action_id ??
    activePlan?.selected_action_id ??
    null;
  const selectedTile =
    activePlan?.tiles?.find((t) => t.action_id === selectedActionId) ??
    activePlan?.selected_tile ??
    null;
  const hasApprovedSelection =
    selectedActionId != null &&
    selectedActionId !== "HOLD_ESCALATE" &&
    (selectedTile != null
      ? selectedTile.verdict === "approved"
      : (activeBriefing?.problem.worst_case_peak_hotspot_c ?? 0) <=
        (activeBriefing?.problem.limit_c ?? 105));
  const altPick = pickAlternativeFallback(activePlan?.tiles, selectedActionId);
  const backupActionId =
    currentApproval?.backup_plan_id ??
    activeBriefing?.approval.fallback.action_id ??
    altPick.tile?.action_id ??
    null;

  // 2s polling fallback while activeApproval is pending; stops immediately on terminal status or unmount
  useEffect(() => {
    const bid = activeApproval?.briefing_id;
    const status = activeApproval?.status;
    if (!bid || bid === "replay" || status !== "pending") {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
      return;
    }

    const pollOnce = async () => {
      try {
        const st = await api.getApprovalState(bid);
        if (!st) return;
        if (st.plan) setAppPlan(st.plan);
        if (st.briefing) setBriefing(st.briefing);
        handleApprovalUpdate({
          type: "approval_update",
          briefing_id: st.briefing_id,
          plan_id: st.plan_id ?? null,
          action_id: st.action_id,
          backup_plan_id: st.backup_plan_id ?? st.fallback_action_id ?? null,
          status: st.status,
          source: st.source,
          responded_by: st.responded_by,
          message: st.message ?? null,
          expires_at: st.expires_at,
          rebrief_briefing_id: st.rebrief_briefing_id ?? null,
          telegram_warning: st.telegram_warning ?? null,
        });
        if (st.status === "rejected_rebrief" && st.rebrief_briefing_id) {
          const rb = await api.getApprovalState(st.rebrief_briefing_id).catch(() => null);
          if (rb && rb.briefing) {
            setBriefing(rb.briefing);
            setActiveApproval({
              briefing_id: rb.briefing_id,
              plan_id: rb.plan_id ?? null,
              action_id: rb.action_id,
              backup_plan_id: rb.backup_plan_id ?? rb.fallback_action_id ?? null,
              status: rb.status as import("@/models/contract").ApprovalStatus,
              source: rb.source,
              responded_by: rb.responded_by,
              expires_at: rb.expires_at,
              message: rb.message ?? null,
              rebrief_briefing_id: rb.rebrief_briefing_id ?? null,
              telegram_warning: rb.telegram_warning ?? null,
            });
          }
        }
      } catch {
        // non-fatal poll failure
      }
    };

    pollIntervalRef.current = setInterval(() => {
      void pollOnce();
    }, 2000);

    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
    };
  }, [
    activeApproval?.briefing_id,
    activeApproval?.status,
    handleApprovalUpdate,
    setActiveApproval,
    setAppPlan,
    setBriefing,
  ]);

  // Live countdown timer — only active while pending, hides immediately when terminal
  useEffect(() => {
    if (!isPendingApproval) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [isPendingApproval, currentApproval?.briefing_id]);

  // Dispatch deferred Telegram & arm 90s timer ONLY AFTER the 8-stage THINKING playback completes
  useEffect(() => {
    const bid = activeApproval?.briefing_id;
    const st = activeApproval?.status;
    if (!bid || bid === "replay" || st !== "pending") return;
    if (activeApproval?.expires_at != null) return;
    if (flow.status === "THINKING" || flow.status === "PREVIEW" || flow.status === "CONFIRMED") return;
    if (dispatchedBidRef.current.has(bid)) return;

    dispatchedBidRef.current.add(bid);
    setDispatchingTelegram(true);
    api
      .postDispatchApprovalTelegram(bid)
      .then((res) => {
        const latest = useAppStore.getState().activeApproval;
        if (latest && latest.briefing_id === bid && latest.status === "pending") {
          setActiveApproval({
            ...latest,
            expires_at: res.expires_at ?? Date.now() / 1000 + 90,
            telegram_warning: res.telegram_warning ?? null,
          });
        }
      })
      .catch(() => {
        // Polling & backend safety fallback cover offline errors cleanly
      })
      .finally(() => {
        setDispatchingTelegram(false);
      });
  }, [
    flow.status,
    activeApproval?.briefing_id,
    activeApproval?.status,
    activeApproval?.expires_at,
    setActiveApproval,
  ]);

  const effectiveExpiresAtMs =
    currentApproval?.expires_at != null
      ? currentApproval.expires_at * 1000
      : activeBriefing?.approval.expires_at != null
      ? activeBriefing.approval.expires_at * 1000
      : null;

  const timerArmed = effectiveExpiresAtMs != null;

  const secondsLeft =
    isPendingApproval && effectiveExpiresAtMs != null
      ? Math.max(0, Math.ceil((effectiveExpiresAtMs - nowMs) / 1000))
      : isPendingApproval
      ? 90
      : 0;

  // Unified decision button handler — calls POST /approvals/{briefing_id}/respond ONLY
  const handleRespondApproval = async (approved: boolean) => {
    const bid = currentApproval?.briefing_id ?? activeBriefing?.briefing_id;
    if (!bid || bid === "replay" || approvalSubmitting || !isPendingApproval) return;

    setApprovalSubmitting(true);
    setDecisionError(null);
    if (approved && currentApproval) {
      setActiveApproval({
        ...currentApproval,
        status: "executing",
        message: `Executing ${selectedActionId ?? currentApproval.action_id}…`,
      });
    }

    try {
      const res = await api.postApprovalRespond(bid, {
        approved,
        responded_by: "dashboard",
      });
      if (res.state) setLiveState(res.state);

      if (res.status === "approved_executed") {
        const planId = res.plan_id ?? currentApproval?.plan_id ?? activeBriefing?.replay_id ?? "";
        const execId = res.executed_action_id ?? selectedActionId ?? "";
        if (planId && activePlan) {
          flow.addToHistory(planId, activePlan.scenario_id, execId);
        }
        setActiveApproval({
          briefing_id: bid,
          plan_id: planId,
          action_id: execId,
          backup_plan_id: currentApproval?.backup_plan_id ?? backupActionId,
          status: "approved_executed",
          source: currentApproval?.source ?? "manual_event",
          responded_by: res.approval?.responded_by ?? "dashboard",
          expires_at: null,
          message: `Approved & executed ${execId} (${planId})`,
          telegram_warning: res.approval?.telegram_warning ?? null,
        });
      } else if (res.status === "rejected_rebrief") {
        if (res.rebrief_briefing && res.rebrief_approval) {
          setBriefing(res.rebrief_briefing);
          setActiveApproval({
            briefing_id: res.rebrief_approval.briefing_id,
            plan_id: res.rebrief_approval.plan_id ?? currentApproval?.plan_id ?? null,
            action_id: res.rebrief_approval.action_id,
            backup_plan_id:
              res.rebrief_approval.backup_plan_id ??
              res.rebrief_approval.fallback_action_id ??
              null,
            status: res.rebrief_approval.status as import("@/models/contract").ApprovalStatus,
            source: res.rebrief_approval.source,
            responded_by: res.rebrief_approval.responded_by,
            expires_at: res.rebrief_approval.expires_at,
            message: `Rejected ${selectedActionId} — re-brief sent to manager`,
            telegram_warning: res.rebrief_approval.telegram_warning ?? null,
          });
        } else {
          setActiveApproval({
            briefing_id: bid,
            plan_id: res.plan_id ?? currentApproval?.plan_id ?? null,
            action_id: selectedActionId,
            backup_plan_id: backupActionId,
            status: "rejected_rebrief",
            source: currentApproval?.source ?? "manual_event",
            responded_by: res.approval?.responded_by ?? "dashboard",
            expires_at: null,
            message: "Rejected — re-brief sent to manager",
            rebrief_briefing_id: res.rebrief_briefing_id ?? null,
            telegram_warning: res.approval?.telegram_warning ?? null,
          });
        }
      } else if (res.approval) {
        setActiveApproval({
          briefing_id: res.approval.briefing_id,
          plan_id: res.approval.plan_id ?? null,
          action_id: res.approval.action_id,
          backup_plan_id: res.approval.backup_plan_id ?? res.approval.fallback_action_id ?? null,
          status: res.approval.status as import("@/models/contract").ApprovalStatus,
          source: res.approval.source,
          responded_by: res.approval.responded_by,
          expires_at: res.approval.expires_at,
          message: res.approval.message ?? null,
          rebrief_briefing_id: res.approval.rebrief_briefing_id ?? null,
          telegram_warning: res.approval.telegram_warning ?? null,
        });
      }
    } catch (err) {
      setDecisionError(
        err instanceof Error ? err.message : "Failed to submit approval decision",
      );
      if (currentApproval) {
        setActiveApproval({ ...currentApproval, status: "pending" });
      }
    } finally {
      setApprovalSubmitting(false);
    }
  };

  const handleResendTelegram = async () => {
    const bid = currentApproval?.briefing_id ?? activeBriefing?.briefing_id;
    if (!bid || resendingTelegram) return;
    setResendingTelegram(true);
    try {
      const res = await api.postResendTelegram(bid);
      if (res.ok && currentApproval) {
        setActiveApproval({ ...currentApproval, telegram_warning: null });
      } else if (currentApproval) {
        setActiveApproval({
          ...currentApproval,
          telegram_warning: res.warning ?? "Telegram resend failed",
        });
      }
    } catch (err) {
      if (currentApproval) {
        setActiveApproval({
          ...currentApproval,
          telegram_warning: err instanceof Error ? err.message : "Telegram resend error",
        });
      }
    } finally {
      setResendingTelegram(false);
    }
  };

  const isRateLimited = Boolean(llmRateLimit?.limited || integrations?.llm?.rate_limited);
  const rateLimitCode = llmRateLimit?.code ?? integrations?.llm?.error_code ?? "429/499";

  const parserStatusLabel = isRateLimited
    ? `Rate Limited (HTTP ${rateLimitCode}) — Change API Key`
    : lastParser === "llm"
    ? `AI (${integrations?.llm.provider ?? "llm"}${integrations?.llm.model ? ` · ${integrations.llm.model}` : ""})`
    : lastParser === "fast_path"
    ? "Offline Rules"
    : lastParser === "refused"
    ? "Unsupported Request"
    : integrations?.llm.ok
    ? `AI (${integrations.llm.provider}${integrations.llm.model ? ` · ${integrations.llm.model}` : ""})`
    : integrations?.llm.provider === "groq" && !integrations.llm.key_configured
    ? "Offline Rules (add GROQ_API_KEY for AI)"
    : "Offline Rules";

  const briefingBadge =
    currentStatus === "approved_executed"
      ? { text: "EXECUTED", cls: "bg-approved-bg text-approved-text border-approved-green" }
      : currentStatus === "executing"
      ? { text: "EXECUTING", cls: "bg-surface-canvas text-cobalt-blue border-cobalt-blue" }
      : currentStatus === "rejected_rebrief"
      ? { text: "RE-BRIEFED", cls: "bg-signal-orange-bg text-signal-orange-text border-signal-orange" }
      : currentStatus === "timed_out_fallback_executed"
      ? { text: "TIMED OUT", cls: "bg-veto-bg text-veto-text border-veto-red" }
      : currentStatus === "pending"
      ? { text: "PENDING", cls: "bg-signal-orange-bg text-signal-orange-text border-signal-orange" }
      : activeBriefing
      ? { text: "READY", cls: "bg-surface-canvas text-cobalt-blue border-cobalt-blue" }
      : { text: "STANDBY", cls: "bg-approved-bg text-approved-text border-approved-green" };

  return (
    <div className="w-full h-full flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden relative bg-surface-canvas">
      {/* Center Workspace: Camera Strip + Dark Framed 3D Viewport + Event Bar */}
      <main className="flex-1 flex flex-col min-w-0 p-3 sm:p-4 lg:p-5 gap-3 lg:overflow-hidden">
        {/* Camera Focus Chips (horizontally swipeable on mobile, wrapping on desktop) */}
        <div className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap pb-1 sm:pb-0 shrink-0">
          <span className="font-mono text-mono-xs text-muted uppercase mr-1">
            CAMERA:
          </span>
          {ASSET_FOCUS_PRESETS.filter((p) => p.id !== "town").map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => handleCameraPresetClick(preset.id)}
              className={`px-2.5 py-1 rounded border font-mono text-mono-xs transition-colors duration-state-change ${
                activeCameraPreset === preset.id
                  ? "bg-cobalt-blue text-on-cobalt-blue border-cobalt-blue font-semibold"
                  : "bg-surface border-outline text-on-surface hover:border-primary"
              }`}
            >
              {preset.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => handleCameraPresetClick("town")}
            className={`px-2.5 py-1 rounded border font-mono text-mono-xs transition-colors duration-state-change ${
              activeCameraPreset === "town"
                ? "bg-primary text-on-primary border-primary font-semibold"
                : "bg-surface border-outline text-on-surface hover:border-primary"
            }`}
            title="Reset camera to full town overview"
          >
            Reset view
          </button>
        </div>

        {/* Large Dark Framed 3D Viewport Container */}
        <div className="relative flex-1 bg-viewport-dark border border-primary rounded overflow-hidden flex flex-col min-h-0">
          {/* Compact Top CAD Bar inside dark viewport */}
          <div className="px-4 py-2 border-b border-outline-strong/30 flex items-center justify-between font-mono text-mono-xs text-on-viewport-dark shrink-0 bg-viewport-dark">
            <div className="flex items-center gap-3">
              <span className="font-semibold tracking-wider uppercase">
                3D VIEWPORT
              </span>
              <span className="text-outline-strong hidden sm:inline">
                LIVE TOWN MICROGRID RENDER TARGET
              </span>
            </div>
            <div className="flex items-center gap-2 tabular-nums">
              {flow.hashVerified && flow.status !== "IDLE" && (
                <span className="px-2 py-0.5 rounded bg-approved-bg text-approved-text border border-approved-green">
                  HASH VERIFIED REPLAY
                </span>
              )}
              <span className="border border-outline-strong/60 px-2 py-0.5 rounded">
                OUTAGE: {liveState?.outage_active ? "YES" : "NO"} · STORM:{" "}
                {liveState ? liveState.storm_intensity.toFixed(1) : "0.0"}
              </span>
            </div>
          </div>

          {/* R3F 3D Canvas Mount */}
          <div className="relative flex-1 min-h-[300px] sm:min-h-[380px] lg:min-h-0">
            <LiveScene />

            {/* Compact 3D Utility & Agent Legend Pill */}
            <div
              data-testid="viewport-legend"
              className="pointer-events-none absolute bottom-3 left-3 z-20 flex items-center gap-3 rounded border border-outline-strong/50 bg-viewport-dark/90 px-2.5 py-1 font-mono text-[11px] text-on-viewport-dark"
            >
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-1.5 w-3 rounded-sm bg-amber-400" aria-hidden="true" />
                Electricity
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-1.5 w-3 rounded-sm bg-sky-400" aria-hidden="true" />
                Water
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-2 w-2 rounded-full bg-teal-300" aria-hidden="true" />
                AI Agents
              </span>
            </div>

            {/* Applied Banner Pill */}
            {flow.status === "APPLIED" && flow.replayId && (
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 bg-surface border border-approved-green px-4 py-1.5 rounded">
                <span className="font-mono text-mono-xs font-semibold text-approved-text">
                  ✓ Plan {flow.replayId.slice(-6)} applied
                </span>
                <button
                  type="button"
                  onClick={handleBackToLive}
                  className="font-mono text-mono-xs text-cobalt-blue underline uppercase"
                >
                  New event
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Bottom: Event Chips + Text Prompt */}
        <div className="bg-surface border border-outline rounded p-3 flex flex-wrap xl:flex-nowrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1.5 flex-wrap shrink-0">
            <span className="font-mono text-mono-xs text-muted uppercase mr-0.5">
              EVENTS:
            </span>
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => handlePresetClick(p.text)}
                disabled={submitting || flow.status === "PREVIEW" || flow.status === "THINKING" || flow.status === "REVEAL"}
                className={`px-2.5 py-1.5 rounded border font-mono text-mono-xs whitespace-nowrap transition-colors duration-state-change ${
                  submitting || flow.status === "PREVIEW" || flow.status === "THINKING" || flow.status === "REVEAL"
                    ? "bg-surface-muted text-muted border-outline cursor-not-allowed"
                    : "bg-surface-canvas text-on-surface border-outline hover:border-primary"
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder="Describe a grid event (e.g., heatwave, storm, blackout, line_b fault)"
            disabled={submitting || flow.status === "PREVIEW" || flow.status === "THINKING" || flow.status === "REVEAL"}
            className="w-full sm:w-auto sm:flex-1 min-w-0 bg-surface-canvas border border-outline rounded px-3 py-2 sm:py-1.5 font-mono text-mono-xs text-on-surface placeholder:text-muted focus:border-cobalt-blue outline-none"
          />
          <button
            type="button"
            onClick={handleSend}
            disabled={submitting || !prompt.trim() || flow.status === "PREVIEW" || flow.status === "THINKING" || flow.status === "REVEAL"}
            className={`px-4 py-1.5 rounded border font-mono text-mono-xs uppercase tracking-wider shrink-0 transition-colors duration-state-change ${
              submitting || !prompt.trim() || flow.status === "PREVIEW" || flow.status === "THINKING" || flow.status === "REVEAL"
                ? "bg-surface-muted text-muted border-outline cursor-not-allowed"
                : "bg-primary text-on-primary border-primary hover:opacity-90"
            }`}
          >
            {submitting ? "Sending…" : "Send"}
          </button>
          <button
            type="button"
            onClick={() => void handleBaselineReset()}
            disabled={resetting || submitting}
            title="Reset town to Normal Day (10:30 AM) baseline"
            className={`px-3 py-1.5 rounded border font-mono text-mono-xs uppercase tracking-wider shrink-0 transition-colors duration-state-change ${
              resetting || submitting
                ? "bg-surface-muted text-muted border-outline cursor-not-allowed"
                : "bg-surface-canvas text-on-surface border-outline hover:border-primary"
            }`}
          >
            {resetting ? "Resetting…" : "Reset"}
          </button>
          {error && (
            <div className="w-full font-mono text-mono-xs text-veto-text bg-veto-bg border border-veto-red rounded px-3 py-1.5">
              {error}
            </div>
          )}
        </div>
      </main>

      {/* Right Column: Inspector Drawer (stacks cleanly below 3D scene on mobile) */}
      <aside
        aria-label="Operations panel"
        className="w-full lg:w-[360px] xl:w-[400px] shrink-0 lg:h-full bg-surface border-t lg:border-t-0 lg:border-l border-outline flex flex-col lg:overflow-hidden"
      >
        {/* Connection / Parser / Scenario Header Strip */}
        <div className="p-3.5 border-b border-outline bg-surface-canvas flex flex-col gap-1.5 shrink-0">
          <div className="flex items-center justify-between font-mono text-mono-xs">
            <div className="flex items-center gap-2">
              <span
                className={`w-2 h-2 rounded-full ${
                  wsStatus === "connected" ? "bg-approved-green" : "bg-veto-red"
                }`}
              />
              <span className="text-on-surface font-semibold uppercase">
                {wsStatus === "connected"
                  ? "Backend Connected"
                  : wsStatus === "reconnecting"
                  ? "Reconnecting…"
                  : "Offline"}
              </span>
            </div>
            <span className="text-muted tabular-nums">
              {simRunning ? `${simSpeed}× live` : `${simSpeed}× paused`}
            </span>
          </div>
          <div className="flex items-center justify-between font-mono text-mono-xs text-muted gap-2">
            <span
              className={`truncate ${isRateLimited ? "text-veto-text font-semibold" : ""}`}
              title={
                isRateLimited
                  ? "Today's LLM API limit has been used. Go to Developer -> Groq & AI Model Integrations to change your API key."
                  : parserStatusLabel
              }
            >
              Parser: {parserStatusLabel}
            </span>
            <span className="truncate" title={liveState?.scenario_id}>
              Scenario: {formatScenarioName(liveState?.scenario_id)}
            </span>
          </div>
          <div className="pt-1 mt-0.5 border-t border-outline flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 font-mono text-mono-xs">
              <span className="flex items-center gap-1.5 truncate">
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    !tgConfigured
                      ? "bg-muted"
                      : tgEnabled
                      ? "bg-approved-green"
                      : "bg-warn-amber"
                  }`}
                />
                <span
                  className={`uppercase font-semibold ${
                    tgEnabled ? "text-approved-text" : "text-muted"
                  }`}
                >
                  Telegram: {!tgConfigured ? "N/A" : tgEnabled ? "ON" : "OFF"}
                </span>
              </span>
              {tgConfigured && (
                <button
                  type="button"
                  data-testid="playground-telegram-toggle"
                  disabled={tgToggling}
                  onClick={() => void handleToggleTelegramStrip(!tgEnabled)}
                  className={`px-2 py-0.5 rounded border font-mono text-mono-xs uppercase transition-colors duration-state-change disabled:opacity-50 ${
                    tgEnabled
                      ? "bg-surface text-veto-text border-veto-red hover:bg-veto-bg"
                      : "bg-surface text-on-surface border-outline hover:border-primary"
                  }`}
                >
                  {tgToggling
                    ? "Saving…"
                    : tgEnabled
                    ? "Turn OFF"
                    : "Turn ON"}
                </button>
              )}
            </div>
            {showTgUnlock && !tgEnabled && (
              <div className="flex items-center gap-1.5">
                <input
                  type="password"
                  value={tgUnlockCode}
                  onChange={(e) => setTgUnlockCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleToggleTelegramStrip(true);
                    }
                  }}
                  placeholder="Unlock code"
                  aria-label="Telegram unlock code"
                  className="flex-1 min-w-0 bg-surface border border-outline rounded px-2 py-1 font-mono text-mono-xs text-on-surface focus:border-cobalt-blue outline-none"
                />
                <button
                  type="button"
                  disabled={tgToggling || !tgUnlockCode.trim()}
                  onClick={() => void handleToggleTelegramStrip(true)}
                  className="px-2 py-1 rounded bg-primary text-on-primary font-mono text-mono-xs uppercase disabled:opacity-50"
                >
                  Unlock
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowTgUnlock(false);
                    setTgUnlockCode("");
                    setTgError(null);
                  }}
                  className="px-2 py-1 rounded border border-outline bg-surface text-muted font-mono text-mono-xs uppercase hover:text-on-surface"
                >
                  ×
                </button>
              </div>
            )}
            {tgError && (
              <div className="font-mono text-mono-xs text-veto-text bg-veto-bg border border-veto-red rounded px-2 py-1">
                {tgError}
              </div>
            )}
          </div>
        </div>

        {/* Briefing & Decision Section */}
        <section
          data-testid="briefing-panel"
          className="p-4 border-b border-outline lg:max-h-[58%] lg:overflow-y-auto flex flex-col gap-3 shrink-0"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-mono text-mono-sm font-semibold text-on-surface uppercase">
              Operator Briefing & Decision
            </h2>
            <span
              className={`font-mono text-mono-xs px-2 py-0.5 rounded border uppercase shrink-0 ${briefingBadge.cls}`}
            >
              {briefingBadge.text}
            </span>
          </div>

          {!activeBriefing ? (
            <div className="font-body text-body-sm text-muted bg-surface-canvas border border-outline rounded p-3">
              Grid running normally. Pick a hazard button below (like Heatwave or Storm), type an event, or wait for the safety monitor.
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {/* Situation Summary */}
              <div className="bg-surface-canvas border border-outline rounded p-3 flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-mono-xs text-muted uppercase">
                    Situation Summary
                  </span>
                  <span className="font-mono text-mono-xs text-muted tabular-nums">
                    {activePlan ? `${activePlan.compute_ms.toFixed(1)} ms · ` : ""}
                    {activeBriefing.narration_source === "llm" ? "AI brief" : "auto-brief"}
                  </span>
                </div>
                <p className="font-body text-body-sm text-on-surface">
                  {activeBriefing.problem.summary}
                </p>
                <div className="font-mono text-mono-xs text-muted tabular-nums pt-0.5">
                  Worst-Case Peak Temp: {activeBriefing.problem.worst_case_peak_hotspot_c.toFixed(1)} °C /{" "}
                  {activeBriefing.problem.limit_c} °C safe limit
                </div>
                <div
                  data-testid="plan-age-indicator"
                  className="font-mono text-mono-xs text-cobalt-blue tabular-nums"
                >
                  Plan {currentApproval?.plan_id ?? activeBriefing.replay_id} · Live temp:{" "}
                  {liveState ? `${liveState.hotspot_c.toFixed(1)} °C` : "--"}
                </div>
              </div>

              {/* Telegram Warning & Retry Button (if Telegram failed) */}
              {currentApproval?.telegram_warning && (
                <div
                  data-testid="telegram-warning-banner"
                  className="p-2.5 rounded border border-signal-orange bg-signal-orange-bg flex items-center justify-between gap-2"
                >
                  <span className="font-mono text-mono-xs text-signal-orange-text">
                    ⚠ {currentApproval.telegram_warning}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleResendTelegram()}
                    disabled={resendingTelegram}
                    className="px-2.5 py-1 rounded border border-signal-orange bg-surface font-mono text-mono-xs text-on-surface hover:border-primary uppercase shrink-0"
                  >
                    {resendingTelegram ? "Sending…" : "Send again"}
                  </button>
                </div>
              )}

              {/* Recommended Plan */}
              <div
                className={`border rounded p-3 flex flex-col gap-1.5 ${
                  hasApprovedSelection
                    ? "bg-approved-bg border-approved-green"
                    : "bg-veto-bg border-veto-red"
                }`}
              >
                <span
                  className={`font-mono text-mono-xs uppercase font-semibold ${
                    hasApprovedSelection ? "text-approved-text" : "text-veto-text"
                  }`}
                >
                  Recommended Plan
                </span>
                <div
                  className={`font-mono text-mono-sm font-semibold ${
                    hasApprovedSelection ? "text-approved-text" : "text-veto-text"
                  }`}
                >
                  {hasApprovedSelection
                    ? `${selectedActionId}: ${selectedTile?.label ?? ""}`
                    : "No safe automated plan passed"}
                </div>
                {hasApprovedSelection && selectedTile && (
                  <div className="font-body text-body-sm text-on-surface">
                    {tileRequiresApproval(selectedTile)
                      ? "Needs operator approval (affects homes/school or backup mode)"
                      : "Low-impact adjustment (Tier 3 / Battery only — Hospital untouched)"}
                  </div>
                )}
                {activeBriefing.decision.why.length > 0 && (
                  <ul className="list-disc list-inside font-body text-body-sm text-on-surface-muted space-y-0.5">
                    {activeBriefing.decision.why.slice(0, 3).map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Options Weighed Accordion */}
              {activeBriefing.options.length > 0 && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowOptions((v) => !v)}
                    className="font-mono text-mono-xs text-cobalt-blue underline"
                  >
                    {showOptions
                      ? "Hide all tested plans"
                      : `Compare all tested plans (${activeBriefing.options.length})`}
                  </button>
                  {showOptions && (
                    <div className="mt-1.5 border border-outline rounded p-2 max-h-32 overflow-y-auto bg-surface-canvas divide-y divide-outline">
                      {activeBriefing.options.map((o) => (
                        <div
                          key={o.action_id}
                          className="flex items-center gap-1.5 font-mono text-mono-xs py-1"
                          title={
                            o.veto_code
                              ? explainVeto(o.veto_code)
                              : "Safe — passes all limits"
                          }
                        >
                          <span
                            className={
                              o.verdict === "vetoed"
                                ? "text-veto-text font-semibold"
                                : "text-approved-text font-semibold"
                            }
                          >
                            {o.verdict === "vetoed" ? "✕" : "✓"}
                          </span>
                          <span className="text-on-surface font-semibold">
                            {o.action_id}
                          </span>
                          <span className="text-muted truncate">{o.label}</span>
                          <span className="ml-auto text-on-surface tabular-nums">
                            {o.worst_case_peak_hotspot_c.toFixed(1)}°C
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Decision Error (non-pending / unexpected failure) */}
              {decisionError && (
                <div
                  data-testid="decision-error-box"
                  className="p-3 rounded bg-veto-bg border border-veto-red font-mono text-mono-xs text-veto-text"
                >
                  {decisionError}
                </div>
              )}

              {/* Single Approval State Machine Controls */}
              {currentStatus === "pending" && currentApproval && (
                <div
                  data-testid="pending-approval-box"
                  className="p-3 rounded border border-signal-orange bg-signal-orange-bg flex flex-col gap-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-mono-xs font-semibold text-signal-orange-text uppercase">
                      {!timerArmed
                        ? dispatchingTelegram
                          ? tgEnabled
                            ? "Sending Telegram briefing…"
                            : "Starting approval timer…"
                          : "Running 8-stage pipeline…"
                        : "Awaiting manager approval"}
                    </span>
                    <span
                      data-testid="approval-countdown"
                      className={`font-mono text-mono-sm font-semibold px-2 py-0.5 rounded border tabular-nums ${
                        !timerArmed
                          ? "bg-surface text-cobalt-blue border-cobalt-blue"
                          : secondsLeft <= 10
                          ? "bg-veto-bg text-veto-text border-veto-red"
                          : "bg-surface text-signal-orange-text border-signal-orange"
                      }`}
                    >
                      {!timerArmed ? "90s queued" : `${secondsLeft}s`}
                    </span>
                  </div>
                  <div className="font-mono text-mono-xs text-on-surface-muted">
                    {!timerArmed
                      ? tgEnabled
                        ? "90s timer starts once 8 stages finish and Telegram sends"
                        : "90s timer starts once 8 pipeline stages finish"
                      : backupActionId
                      ? `Timeout backup: ${backupActionId}`
                      : activeBriefing.approval.fallback.policy}
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void handleRespondApproval(true)}
                      disabled={approvalSubmitting || (timerArmed && secondsLeft <= 0)}
                      className="flex-1 py-1.5 rounded bg-approved-text text-on-primary font-mono text-mono-xs uppercase disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {approvalSubmitting ? "Executing…" : "Approve & Apply"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRespondApproval(false)}
                      disabled={approvalSubmitting || (timerArmed && secondsLeft <= 0)}
                      className="flex-1 py-1.5 rounded bg-surface border border-veto-red text-veto-text hover:bg-veto-bg font-mono text-mono-xs uppercase disabled:opacity-50 disabled:cursor-not-allowed"
                      title={
                        backupActionId
                          ? `Reject ${selectedActionId} and re-brief backup ${backupActionId}`
                          : `Reject ${selectedActionId}`
                      }
                    >
                      {backupActionId ? `Reject → ${backupActionId}` : "Reject"}
                    </button>
                  </div>
                </div>
              )}

              {currentStatus === "executing" && (
                <div
                  data-testid="executing-status-box"
                  className="p-2.5 rounded border border-cobalt-blue bg-surface-canvas font-mono text-mono-xs text-cobalt-blue font-semibold"
                >
                  Executing {selectedActionId ?? currentApproval?.action_id}…
                </div>
              )}

              {currentStatus === "approved_executed" && (
                <div
                  data-testid="applied-status-box"
                  className="p-2.5 rounded border border-approved-green bg-approved-bg font-mono text-mono-xs text-approved-text font-semibold"
                >
                  ✓ Executed {currentApproval?.action_id ?? selectedActionId} (
                  {currentApproval?.plan_id ?? activeBriefing.replay_id})
                  {currentApproval?.responded_by
                    ? ` · by ${currentApproval.responded_by}`
                    : ""}
                </div>
              )}

              {currentStatus === "rejected_rebrief" && (
                <div
                  data-testid="rebrief-status-box"
                  className="p-2.5 rounded border border-signal-orange bg-signal-orange-bg font-mono text-mono-xs text-signal-orange-text font-semibold"
                >
                  Rejected — re-brief sent to manager
                </div>
              )}

              {currentStatus === "timed_out_fallback_executed" && (
                <div
                  data-testid="timeout-status-box"
                  className="p-2.5 rounded border border-veto-red bg-veto-bg font-mono text-mono-xs text-veto-text font-semibold"
                >
                  Timed out — backup {backupActionId ?? "fallback"} executed (timeout fallback)
                </div>
              )}
            </div>
          )}
        </section>

        {/* Agent Message Feed */}
        <section className="flex-1 flex flex-col min-h-[220px] lg:min-h-0 p-4 gap-2.5 lg:overflow-hidden">
          <div className="flex items-center justify-between gap-2 shrink-0">
            <h2 className="font-mono text-mono-sm font-semibold text-on-surface uppercase">
              Agent Message Feed
            </h2>
            <span className="font-mono text-mono-xs text-muted tabular-nums">
              {agentMessages.length} EVENTS
            </span>
          </div>

          {selectedAgentFilter && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-surface-canvas border border-cobalt-blue font-mono text-mono-xs text-cobalt-blue shrink-0">
              <span className="truncate font-semibold">
                Filter:{" "}
                {AGENT_NODES.find((a) => a.id === selectedAgentFilter)?.name ??
                  selectedAgentFilter}
              </span>
              <button
                type="button"
                onClick={() => setSelectedAgentFilter(null)}
                className="text-on-surface underline shrink-0"
              >
                Show all
              </button>
            </div>
          )}

          <div className="max-h-[280px] lg:max-h-none lg:flex-1 overflow-y-auto divide-y divide-outline border-t border-b border-outline pr-1">
            {(() => {
              const activeAgentSpec = selectedAgentFilter
                ? AGENT_NODES.find((a) => a.id === selectedAgentFilter)
                : null;
              const visibleMessages = activeAgentSpec
                ? [...agentMessages]
                    .reverse()
                    .filter((m) =>
                      activeAgentSpec.keywords.some((kw) =>
                        m.text.toLowerCase().includes(kw),
                      ),
                    )
                : [...agentMessages].reverse();

              if (visibleMessages.length === 0) {
                return (
                  <div className="py-4 font-body text-body-sm text-muted">
                    {selectedAgentFilter
                      ? "No messages matching this agent yet. Click 'Show all' to view all events."
                      : "No agent messages yet. Live autonomous checks and plan events appear here."}
                  </div>
                );
              }
              return visibleMessages.map((m) => {
                const badgeCls =
                  m.severity === "critical" || m.severity === "warning"
                    ? "bg-veto-bg border-veto-red text-veto-text"
                    : m.kind === "auto_action"
                    ? "bg-approved-bg border-approved-green text-approved-text"
                    : "bg-surface-canvas border-outline text-on-surface";

                return (
                  <div key={m.id} className="py-2.5 flex flex-col gap-1">
                    <div className="flex items-center justify-between font-mono text-mono-xs">
                      <span
                        className={`px-2 py-0.5 rounded border font-semibold ${badgeCls}`}
                      >
                        {m.kind === "auto_action" ? "auto" : m.kind}
                      </span>
                      <span className="text-muted tabular-nums">
                        t+{Math.round(m.t_sim_min)}m
                      </span>
                    </div>
                    <p className="font-body text-body-sm text-on-surface leading-snug">
                      {m.text}
                    </p>
                  </div>
                );
              });
            })()}
          </div>
        </section>
      </aside>

      {/* Modals / Overlays */}
      {flow.status === "PREVIEW" && flow.pendingEvent && flow.eventResponse && (
        <PreviewCard
          event={flow.pendingEvent}
          response={flow.eventResponse}
          submitting={submitting}
          confirmError={confirmError}
          onConfirm={handleConfirm}
          onEdit={handleEdit}
          onCancel={handleCancel}
        />
      )}
      {flow.status === "THINKING" && flow.plan && (
        <ThinkingPanel plan={flow.plan} />
      )}
      {flow.status === "REVEAL" && flow.plan && (
        <RevealOverlay plan={flow.plan} onComplete={handleRevealComplete} />
      )}
    </div>
  );
}
