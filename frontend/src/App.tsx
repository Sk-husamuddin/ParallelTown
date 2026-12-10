/**
 * App — iteration 3 shell.
 *
 * BootScreen → Layout (sidebar + lazy routes + LiveScene).
 * The 3D live scene lives in Layout-level LiveScene, not rebuilt on navigation.
 * BootScreen is self-contained: it marks all six boot tasks (fonts, routes,
 * assets, ws, health, state) and drives the progress bar.
 */

import { useEffect, useState, useRef } from "react";
import { BootScreen } from "@/components/BootScreen";
import { Layout } from "@/components/Layout";
import { api, wsClient } from "@/api/client";
import { useBootStore } from "@/state/bootStore";
import { useAppStore } from "@/state/store";

export default function App() {
  const { reset, setError } = useBootStore(
    (s) => ({ reset: s.reset, setError: s.setError }),
  );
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

  const [bootComplete, setBootComplete] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const wasConnectedRef = useRef(false);

  // Single shared WebSocket + approval_update subscription for the whole app.
  // On WS reconnect, fetches active approval state and latest microgrid state once.
  useEffect(() => {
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
      unsubTick();
      unsubApproval();
      unsubStatus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleBootComplete = () => setBootComplete(true);
  const handleBootError = (err: string | null) => setBootError(err);

  const handleRetry = () => {
    reset();
    setBootError(null);
  };

  const handleContinue = () => {
    setBootError(null);
    setBootComplete(true);
  };

  return (
    <div className="fixed inset-0 z-0 bg-surface-canvas text-on-surface overflow-hidden">
      {!bootComplete ? (
        <BootScreen onComplete={handleBootComplete} />
      ) : (
        <Layout />
      )}

      {/* Boot error overlay (when backend unreachable after boot) */}
      {bootError && !bootComplete && (
        <div className="fixed inset-0 z-[60] bg-surface-canvas flex items-center justify-center p-6">
          <div className="bg-surface border border-veto-red rounded p-6 w-full max-w-md flex flex-col gap-4">
            <div className="font-mono text-mono-md font-semibold text-on-surface uppercase">
              PARALLELTOWN
            </div>
            <div className="font-body text-body-sm text-veto-text bg-veto-bg border border-veto-red rounded p-3">
              {bootError}
            </div>
            <div className="flex gap-3">
              <button
                onClick={handleRetry}
                className="px-4 py-2 rounded border border-outline bg-surface text-on-surface hover:border-primary font-mono text-mono-xs uppercase"
              >
                Retry
              </button>
              <button
                onClick={handleContinue}
                className="px-4 py-2 rounded bg-primary text-on-primary font-mono text-mono-xs uppercase"
              >
                Continue with sample data
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
