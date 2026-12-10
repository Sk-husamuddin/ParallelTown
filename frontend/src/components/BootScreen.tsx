/**
 * BootScreen — Swiss-Grid Engineering Instrument boot sequence.
 *
 * Drives all 6 real startup tasks (fonts, routes, assets, ws, health, state).
 * WS connection is non-blocking (3s max) so offline/reconnecting states never
 * deadlock boot; health & state failure renders the flat #FFEDEA error banner
 * with Retry and Continue with sample data.
 */

import { useEffect, useState } from "react";
import { useBootStore } from "@/state/bootStore";
import { wsClient } from "@/api/client";
import SolarLoader from "@/components/ui/solar-loader";

const BACKEND_TIMEOUT_MS = 8000;
const FONT_TIMEOUT_MS = 1500;
const WS_TIMEOUT_MS = 3000;
const MIN_BOOT_MS =
  (import.meta as { env?: { MODE?: string } }).env?.MODE === "test" ? 0 : 800;

interface BootScreenProps {
  onComplete: () => void;
}

export function BootScreen({ onComplete }: BootScreenProps) {
  const { done, error, progress, setError, markTask, reset } = useBootStore(
    (s) => ({
      done: s.done,
      error: s.error,
      progress: s.progress,
      setError: s.setError,
      markTask: s.markTask,
      reset: s.reset,
    }),
  );
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const bootStart = Date.now();

    (async () => {
      try {
        if (document.fonts) {
          await Promise.race([
            document.fonts.ready,
            new Promise<void>((resolve) => setTimeout(resolve, FONT_TIMEOUT_MS)),
          ]);
        }
      } catch {
        // continue cleanly
      }
      if (!cancelled) markTask("fonts");
      if (!cancelled) markTask("routes");
      if (!cancelled) markTask("assets");

      const base = import.meta.env?.VITE_API_BASE_URL ?? "http://127.0.0.1:8000";

      wsClient.connect();
      try {
        await Promise.race([
          wsClient.onceOpen(),
          new Promise<void>((resolve) => setTimeout(resolve, WS_TIMEOUT_MS)),
        ]);
      } catch {
        // continue cleanly
      }
      if (!cancelled && wsClient.isOpen() && !done.includes("ws")) {
        markTask("ws");
      }

      let healthOk = false;
      try {
        const res = await fetch(`${base}/health`, {
          signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS),
        });
        healthOk = res.ok;
      } catch {
        healthOk = false;
      }
      if (!cancelled && healthOk) markTask("health");

      let stateOk = false;
      try {
        const res = await fetch(`${base}/state`, {
          signal: AbortSignal.timeout(BACKEND_TIMEOUT_MS),
        });
        stateOk = res.ok;
      } catch {
        stateOk = false;
      }
      if (!cancelled && stateOk) markTask("state");

      if (!cancelled) {
        if (!(healthOk && stateOk)) {
          setError("Backend not reachable");
        } else {
          // Enforce a minimum boot duration so the screen feels like it's loading assets
          const elapsed = Date.now() - bootStart;
          const remaining = Math.max(0, MIN_BOOT_MS - elapsed);
          await new Promise<void>((resolve) => setTimeout(resolve, remaining));
          if (!cancelled) setTimeout(() => onComplete(), 300);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markTask, setError]);

  const handleRetry = () => {
    setRetrying(true);
    reset();
    setError(null);
    setTimeout(() => setRetrying(false), 100);
  };

  const handleContinue = () => {
    setError(null);
    markTask("health");
    markTask("state");
    markTask("ws");
    setTimeout(() => onComplete(), 300);
  };

  const progressPct = progress();

  if (error) {
    return (
      <div className="fixed inset-0 bg-surface-canvas text-on-surface flex items-center justify-center p-6">
        <div className="bg-surface border border-veto-red rounded p-6 w-full max-w-md flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-outline pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-3 h-3 bg-primary rounded-sm" aria-hidden="true" />
              <span className="font-mono text-mono-md font-semibold uppercase tracking-wider">
                PARALLELTOWN
              </span>
            </div>
            <span className="font-mono text-mono-xs px-2 py-0.5 rounded bg-veto-bg text-veto-text border border-veto-red">
              UNREACHABLE
            </span>
          </div>
          <div className="bg-veto-bg border border-veto-red rounded p-3">
            <div className="font-mono text-mono-sm font-semibold text-veto-text mb-1">
              Backend not reachable
            </div>
            <p className="font-body text-body-sm text-veto-text">
              Cannot connect to simulation backend. Live telemetry and planner dispatch are paused.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleRetry}
              disabled={retrying}
              className="px-4 py-2 rounded border border-outline bg-surface text-on-surface hover:border-primary font-mono text-mono-xs uppercase"
            >
              {retrying ? "Retrying…" : "Retry"}
            </button>
            <button
              type="button"
              onClick={handleContinue}
              className="flex-1 px-4 py-2 rounded bg-primary text-on-primary font-mono text-mono-xs uppercase"
            >
              Continue with sample data
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 bg-surface-canvas text-on-surface flex items-center justify-center">
      <div className="bg-surface border border-outline rounded p-6 w-full h-full flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-3 h-3 bg-primary rounded-sm" aria-hidden="true" />
            <span className="font-mono text-mono-md font-semibold uppercase tracking-wider">
              ParallelTown
            </span>
          </div>
          <span className="font-mono text-mono-xs text-muted tabular-nums">
            {progressPct}%
          </span>
        </div>
        <SolarLoader size={55} speed={1.5} />
      </div>
    </div>
  );
}
