/**
 * App — ParallelTown root shell.
 *
 * StardustStagePreloader ("PARALLELTOWN" + Enter button) → smooth lift transition
 * straight into Layout (sidebar + lazy routes + live 3D Playground).
 * WebSocket + initial telemetry state pre-warm behind the gate so Playground is
 * already live the instant the gate lifts.
 */

import { useEffect, useRef, useState } from "react";
import { StardustStagePreloader, type StardustPhase } from "@/components/ui";
import { Layout } from "@/components/Layout";
import { api, wsClient } from "@/api/client";
import { useAppStore } from "@/state/store";

export default function App() {
  const {
    setWsConnected,
    setWsStatus,
    handleTick,
    handleApprovalUpdate,
    setState,
    setPlan,
    setBriefing,
    setActiveApproval,
    setSimSpeed,
    setSimRunning,
  } = useAppStore((s) => ({
    setWsConnected: s.setWsConnected,
    setWsStatus: s.setWsStatus,
    handleTick: s.handleTick,
    handleApprovalUpdate: s.handleApprovalUpdate,
    setState: s.setState,
    setPlan: s.setPlan,
    setBriefing: s.setBriefing,
    setActiveApproval: s.setActiveApproval,
    setSimSpeed: s.setSimSpeed,
    setSimRunning: s.setSimRunning,
  }));

  const wasConnectedRef = useRef(false);
  const [stageReadyFor3D, setStageReadyFor3D] = useState(false);
  const revealWarmTimerRef = useRef<number | null>(null);

  const handlePhaseChange = (phase: StardustPhase) => {
    if (phase === "lift" || phase === "done") {
      if (revealWarmTimerRef.current !== null) {
        window.clearTimeout(revealWarmTimerRef.current);
        revealWarmTimerRef.current = null;
      }
      setStageReadyFor3D(true);
    } else if (phase === "reveal" && !stageReadyFor3D && revealWarmTimerRef.current === null) {
      // Preload Playground chunk immediately, then mount Three.js after fade-in settles
      void import("@/routes/Playground");
      revealWarmTimerRef.current = window.setTimeout(() => {
        revealWarmTimerRef.current = null;
        setStageReadyFor3D(true);
      }, 1150);
    }
  };

  // Single shared WebSocket + approval_update subscription for the whole app.
  // Pre-warms live microgrid state behind the Enter screen and re-syncs on reconnect.
  useEffect(() => {
    void api.getState().then((st) => setState(st)).catch(() => null);

    const unsubTick = wsClient.onTick((tick) => handleTick(tick));
    const unsubApproval = wsClient.onApprovalUpdate((u) => handleApprovalUpdate(u));
    const unsubStatus = wsClient.onStatusChange((status) => {
      setWsConnected(status === "connected");
      setWsStatus(status);
      if (status === "connected") {
        const shouldRehydrate = wasConnectedRef.current;
        wasConnectedRef.current = true;
        if (shouldRehydrate) {
          void (async () => {
            try {
              const [st, act] = await Promise.all([
                api.getState().catch(() => null),
                api.getActiveApproval().catch(() => null),
              ]);
              if (st) setState(st);
              if (act) {
                if (act.sim_speed != null) setSimSpeed(act.sim_speed);
                if (act.sim_running != null) setSimRunning(act.sim_running);
                if (act.plan) setPlan(act.plan);
                if (act.briefing) setBriefing(act.briefing);
                if (act.approval) {
                  setActiveApproval({
                    briefing_id: act.approval.briefing_id,
                    plan_id: act.approval.plan_id ?? null,
                    action_id: act.approval.action_id,
                    backup_plan_id: act.approval.backup_plan_id ?? act.approval.fallback_action_id ?? null,
                    status: act.approval.status as import("@/models/contract").ApprovalStatus,
                    source: act.approval.source,
                    responded_by: act.approval.responded_by,
                    expires_at: act.approval.expires_at,
                    message: act.approval.message ?? null,
                    rebrief_briefing_id: act.approval.rebrief_briefing_id ?? null,
                    telegram_warning: act.approval.telegram_warning ?? null,
                  });
                }
              }
            } catch {
              // ignore reconnect sync error
            }
          })();
        }
      }
    });
    wsClient.connect();
    return () => {
      if (revealWarmTimerRef.current !== null) {
        window.clearTimeout(revealWarmTimerRef.current);
      }
      unsubTick();
      unsubApproval();
      unsubStatus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="fixed inset-0 z-0 bg-surface-canvas text-on-surface overflow-hidden">
      <StardustStagePreloader
        word="PARALLELTOWN"
        caption="AUTONOMOUS MICROGRID DIGITAL TWIN"
        acts={[
          "Syncing grid telemetry",
          "Calibrating IEC 60076-7 thermal core",
          "Waking autonomous agents",
          "Staging town digital twin",
        ]}
        durationMs={1800}
        morphMs={1600}
        liftMs={1000}
        enterLabel="ENTER PARALLELTOWN"
        waitForEnter
        rain={false}
        onPhaseChange={handlePhaseChange}
        height="100vh"
      >
        {stageReadyFor3D ? <Layout /> : null}
      </StardustStagePreloader>
    </div>
  );
}
