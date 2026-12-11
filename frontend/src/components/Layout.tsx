/**
 * Layout — Swiss-Grid Engineering Instrument top-level shell.
 *
 * - Fixed 48px Top Utility Header: brand badge, single shared WS sim-clock &
 *   speed warp (1x..24x + pause/resume), and live hotspot / grid mode / backend pills.
 * - 208px Labelled Left Rail + Fluid #F4F4F0 Workspace.
 * - Routes lazy-loaded with clean PageLoader state.
 */

import { Suspense, lazy, useEffect, useState } from "react";
import { Sidebar } from "@/components/Sidebar";
import { PageLoader } from "@/components/PageLoader";
import { api, wsClient } from "@/api/client";
import { useAppStore, type RouteId } from "@/state/store";

const Playground = lazy(() => import("@/routes/Playground").then((m) => ({ default: m.Playground })));
const DecisionStory = lazy(() => import("@/routes/DecisionStory").then((m) => ({ default: m.DecisionStory })));
const AgentThinking = lazy(() => import("@/routes/AgentThinking").then((m) => ({ default: m.AgentThinking })));
const Futures = lazy(() => import("@/routes/Futures").then((m) => ({ default: m.Futures })));
const PhysicsLab = lazy(() => import("@/routes/PhysicsLab").then((m) => ({ default: m.PhysicsLab })));
const AuditReplay = lazy(() => import("@/routes/AuditReplay").then((m) => ({ default: m.AuditReplay })));
const Scenarios = lazy(() => import("@/routes/Scenarios").then((m) => ({ default: m.Scenarios })));
const Developer = lazy(() => import("@/routes/Developer").then((m) => ({ default: m.Developer })));

const ROUTES: { id: RouteId; component: React.ComponentType }[] = [
  { id: "playground", component: Playground },
  { id: "decision-story", component: DecisionStory },
  { id: "agent-thinking", component: AgentThinking },
  { id: "futures", component: Futures },
  { id: "physics-lab", component: PhysicsLab },
  { id: "audit-replay", component: AuditReplay },
  { id: "scenarios", component: Scenarios },
  { id: "developer", component: Developer },
];

const SPEEDS = [1, 2, 5, 12, 24] as const;

export function Layout() {
  const {
    activeRoute,
    setActiveRoute,
    state: liveState,
    wsStatus,
    simSpeed,
    simRunning,
    llmRateLimit,
    setLlmRateLimit,
  } = useAppStore((s) => ({
    activeRoute: s.activeRoute,
    setActiveRoute: s.setActiveRoute,
    state: s.state,
    wsStatus: s.wsStatus,
    simSpeed: s.simSpeed,
    simRunning: s.simRunning,
    llmRateLimit: s.llmRateLimit,
    setLlmRateLimit: s.setLlmRateLimit,
  }));

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [routeError, setRouteError] = useState<Error | null>(null);
  const [rateBannerDismissed, setRateBannerDismissed] = useState(false);

  useEffect(() => {
    setRouteError(null);
  }, [activeRoute]);

  useEffect(() => {
    let cancelled = false;
    api
      .getHealthIntegrations()
      .then((res) => {
        if (cancelled) return;
        if (res.llm?.rate_limited) {
          setRateBannerDismissed(false);
          setLlmRateLimit({
            limited: true,
            code: res.llm.error_code ?? 429,
            message:
              res.llm.error_message ??
              "LLM API rate limit reached today. Please change your API key.",
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeRoute, setLlmRateLimit]);

  useEffect(() => {
    if (llmRateLimit?.limited) {
      setRateBannerDismissed(false);
    }
  }, [llmRateLimit?.limited, llmRateLimit?.code]);

  const RouteComponent =
    ROUTES.find((r) => r.id === activeRoute)?.component ?? Playground;

  const dayNumber = liveState
    ? Math.floor(liveState.timestamp_sim_min / 1440) + 1
    : null;
  const simHour = liveState?.sim_hour;
  const totalMinutes =
    simHour !== undefined ? Math.floor(((simHour % 24) + 24) % 24 * 60) : null;
  const h24 = totalMinutes !== null ? Math.floor(totalMinutes / 60) % 24 : null;
  const mins = totalMinutes !== null ? totalMinutes % 60 : null;
  const period = h24 !== null ? (h24 >= 12 ? "PM" : "AM") : "";
  const h12 = h24 !== null ? (h24 % 12 === 0 ? 12 : h24 % 12) : null;
  const simClockDisplay =
    dayNumber != null && h12 !== null && mins !== null
      ? `Day ${dayNumber} · ${String(h12).padStart(2, "0")}:${String(mins).padStart(2, "0")} ${period}`
      : "--:--";
  // Real-life daytime window: 06:00 AM through 06:29 PM is Day; 06:30 PM through 05:59 AM is Night
  const isDaylight = simHour !== undefined ? simHour >= 6 && simHour < 18.5 : true;
  const hotspotVal = liveState ? liveState.hotspot_c : null;
  const isHotspotAlert = hotspotVal != null && hotspotVal > 105;
  const isHotspotWarn = hotspotVal != null && hotspotVal > 95 && hotspotVal <= 105;

  return (
    <div className="fixed inset-0 z-0 flex flex-col overflow-hidden bg-surface-canvas text-on-surface font-body">
      {/* Responsive Top Utility Header */}
      <header className="bg-surface border-b border-outline flex flex-wrap sm:flex-nowrap items-center justify-between px-3 sm:px-5 py-1.5 sm:py-0 min-h-[48px] shrink-0 gap-2 sm:gap-3">
        {/* Brand + Mobile Menu Button */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="mobile-menu-btn"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="Open navigation menu"
            className="md:hidden px-2 py-1 rounded border border-outline bg-surface-canvas font-mono text-mono-xs text-on-surface"
          >
            ☰
          </button>
          <img
            src="/paralleltown-logo.svg"
            alt="ParallelTown logo"
            className="w-6 h-6 rounded-sm shrink-0"
          />
          <span className="font-mono text-mono-md font-semibold tracking-wider text-on-surface uppercase whitespace-nowrap">
            PARALLELTOWN
          </span>
        </div>

        {/* Sim Clock + Speed Warp + Pause/Resume (single shared WS) */}
        <div className="flex items-center border border-outline rounded bg-surface-canvas divide-x divide-outline overflow-x-auto max-w-full">
          <span
            data-testid="sim-clock"
            className="font-mono text-mono-sm text-on-surface px-3 py-1 tabular-nums whitespace-nowrap"
            title={
              isDaylight
                ? "Real-life Daytime (06:00 AM – 06:30 PM)"
                : "Real-life Nighttime (06:30 PM – 06:00 AM)"
            }
          >
            {isDaylight ? "☀" : "🌙"} {simClockDisplay} ({isDaylight ? "Day" : "Night"})
          </span>
          <div
            className="flex items-center font-mono text-mono-xs tabular-nums"
            role="group"
            aria-label="Simulation speed"
          >
            {SPEEDS.map((speed) => (
              <button
                key={speed}
                type="button"
                onClick={() => wsClient.setSpeed(speed)}
                className={`px-2.5 py-1 transition-colors duration-state-change whitespace-nowrap ${
                  speed === simSpeed
                    ? "bg-primary text-on-primary font-semibold"
                    : "text-muted hover:text-on-surface hover:bg-surface-muted/50"
                }`}
              >
                {speed}×
              </button>
            ))}
          </div>
          <div className="flex items-center">
            <button
              type="button"
              onClick={() => wsClient.pause()}
              aria-label="Pause"
              title="Pause clock"
              className={`px-2.5 py-1.5 flex items-center justify-center transition-colors duration-state-change ${
                !simRunning
                  ? "bg-veto-bg text-veto-text"
                  : "text-muted hover:text-on-surface hover:bg-surface-muted/60"
              }`}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <rect x="2.5" y="2" width="2.2" height="8" fill="currentColor" />
                <rect x="7.3" y="2" width="2.2" height="8" fill="currentColor" />
              </svg>
            </button>
            <button
              type="button"
              onClick={() => wsClient.resume()}
              aria-label="Resume"
              title="Resume clock"
              className={`px-2.5 py-1.5 flex items-center justify-center transition-colors duration-state-change ${
                simRunning
                  ? "bg-approved-bg text-approved-text"
                  : "text-muted hover:text-on-surface hover:bg-surface-muted/60"
              }`}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <polygon points="3,2 10,6 3,10" fill="currentColor" />
              </svg>
            </button>
          </div>
        </div>

        {/* Live Telemetry & Backend Status Pill Strip */}
        <div className="hidden lg:flex items-center border border-outline rounded divide-x divide-outline bg-surface font-mono text-mono-xs tabular-nums shrink-0">
          <div
            className="px-3 py-1.5 flex items-center gap-2 whitespace-nowrap"
            title="Transformer core hot-spot temperature vs 105 °C safe operating limit"
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isHotspotAlert
                  ? "bg-veto-red"
                  : isHotspotWarn
                  ? "bg-signal-orange"
                  : "bg-approved-green"
              }`}
              aria-hidden="true"
            />
            <span className={isHotspotAlert ? "text-veto-text font-semibold" : "text-on-surface"}>
              TRANSFORMER TEMP: {hotspotVal != null ? `${hotspotVal.toFixed(1)} °C` : "--"} / 105 °C
            </span>
          </div>
          <div
            className="px-3 py-1.5 whitespace-nowrap"
            title="Utility connection status"
          >
            <span className="text-on-surface">
              GRID: {liveState?.outage_active ? "ISLANDED (BACKUP)" : "UTILITY CONNECTED"}
            </span>
          </div>
          <div className="px-3 py-1.5 flex items-center gap-2 whitespace-nowrap">
            <span
              className={`w-2 h-2 rounded-full ${
                wsStatus === "connected" ? "bg-approved-green" : "bg-veto-red"
              }`}
              aria-hidden="true"
            />
            <span className="text-on-surface uppercase">
              BACKEND: {wsStatus === "connected" ? "LIVE" : wsStatus}
            </span>
          </div>
        </div>
      </header>

      {llmRateLimit?.limited && !rateBannerDismissed && (
        <div
          data-testid="llm-rate-limit-banner"
          className="bg-veto-bg border-b border-veto-red px-5 py-2 flex flex-wrap items-center justify-between gap-3 shrink-0"
        >
          <div className="flex items-center gap-2 font-mono text-mono-xs text-veto-text">
            <span className="font-semibold uppercase px-1.5 py-0.5 rounded border border-veto-red bg-surface">
              HTTP {llmRateLimit.code ?? "429/499"} RATE LIMIT
            </span>
            <span>
              You have used all of today&apos;s LLM API limits — please change your API key in Developer settings.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setActiveRoute("developer")}
              className="font-mono text-mono-xs px-2.5 py-1 rounded bg-veto-red text-on-primary font-semibold uppercase"
            >
              Change API Key
            </button>
            <button
              type="button"
              onClick={() => setRateBannerDismissed(true)}
              className="font-mono text-mono-xs px-2 py-1 rounded border border-veto-red text-veto-text bg-surface"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Shell */}
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <Sidebar
          active={activeRoute}
          onSelect={setActiveRoute}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-surface-canvas">
          <Suspense
            fallback={
              <PageLoader page={activeRoute} pending={true} error={null} onRetry={() => {}} />
            }
          >
            {routeError ? (
              <PageLoader
                page={activeRoute}
                pending={false}
                error={routeError}
                onRetry={() => setRouteError(null)}
              />
            ) : (
              <RouteComponent />
            )}
          </Suspense>
        </div>
      </div>
    </div>
  );
}
