/**
 * Sidebar — Responsive Swiss-Grid Navigation Rail.
 *
 * - Primary items: Playground, Decision Story
 * - Collapsible "Advanced" group: Futures, Physics Lab, Agent Thinking,
 *   Scenarios & Benchmark, Audit & Replay, Developer & States
 * - Desktop (md+): fixed 208px rail with telemetry summary footer
 * - Mobile (< md): slide-over drawer toggled from header hamburger button
 */

import { useEffect, useState } from "react";
import { useAppStore, type RouteId } from "@/state/store";

interface SidebarProps {
  active: RouteId;
  onSelect: (item: RouteId) => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
}

const PRIMARY_ITEMS: { id: RouteId; label: string; desc: string }[] = [
  {
    id: "playground",
    label: "Playground",
    desc: "Live 3D town twin, hazard triggers & quick event prompt",
  },
  {
    id: "decision-story",
    label: "Decision Story",
    desc: "Guided 7-stage plain-English walkthrough of the crisis plan",
  },
];

const ADVANCED_ITEMS: { id: RouteId; label: string; desc: string }[] = [
  {
    id: "futures",
    label: "Futures",
    desc: "Side-by-side 8-plan comparison (Do Nothing vs Safe vs Blocked)",
  },
  {
    id: "physics-lab",
    label: "Physics Lab",
    desc: "Manual battery, load & pump safety sandbox",
  },
  {
    id: "agent-thinking",
    label: "Agent Thinking",
    desc: "Live alerts and 8-step AI decision reasoning trace",
  },
  {
    id: "scenarios",
    label: "Scenarios & Benchmark",
    desc: "5 emergency scenarios, 3 safety stress tests & 8/8 benchmark",
  },
  {
    id: "audit-replay",
    label: "Audit & Replay",
    desc: "Deterministic SHA-256 verification & replay history",
  },
  {
    id: "developer",
    label: "Developer & States",
    desc: "API health, Groq LLM configuration, Telegram switch & diagnostics",
  },
];

export function Sidebar({
  active,
  onSelect,
  mobileOpen = false,
  onCloseMobile,
}: SidebarProps) {
  const liveState = useAppStore((s) => s.state);
  const isAdvancedActive = ADVANCED_ITEMS.some((i) => i.id === active);
  const [advancedOpen, setAdvancedOpen] = useState(isAdvancedActive);

  useEffect(() => {
    if (isAdvancedActive) setAdvancedOpen(true);
  }, [isAdvancedActive]);

  const handleSelect = (id: RouteId) => {
    onSelect(id);
    onCloseMobile?.();
  };

  const handleKeyDown = (e: React.KeyboardEvent, item: RouteId) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      handleSelect(item);
    }
  };

  const renderItemButton = (item: { id: RouteId; label: string; desc: string }) => {
    const isActive = active === item.id;
    return (
      <button
        key={item.id}
        type="button"
        data-testid={`nav-item-${item.id}`}
        onClick={() => handleSelect(item.id)}
        onKeyDown={(e) => handleKeyDown(e, item.id)}
        role="menuitem"
        aria-selected={isActive}
        title={item.desc}
        className={`relative w-full flex items-center gap-2.5 px-4 py-2.5 text-left text-label-lg transition-colors duration-state-change ${
          isActive
            ? "bg-surface-canvas text-on-surface font-semibold"
            : "text-muted hover:text-on-surface hover:bg-surface-canvas/60 font-medium"
        }`}
      >
        {isActive && (
          <span
            className="absolute left-0 top-1.5 bottom-1.5 bg-signal-orange"
            style={{ width: "3px" }}
            aria-hidden="true"
          />
        )}
        <span className="truncate">{item.label}</span>
      </button>
    );
  };

  const railBody = (
    <div className="flex-1 flex flex-col justify-between overflow-y-auto h-full">
      <div className="flex-1 flex flex-col overflow-y-auto">
        <nav className="flex flex-col py-2" aria-label="Primary">
          {PRIMARY_ITEMS.map(renderItemButton)}

          {/* Collapsible Advanced Group */}
          <div className="mt-2 pt-2 border-t border-outline">
            <button
              type="button"
              data-testid="nav-advanced-toggle"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((o) => !o)}
              className="w-full flex items-center justify-between px-4 py-2 font-mono text-mono-xs text-muted hover:text-on-surface uppercase tracking-wider"
            >
              <span>Advanced</span>
              <span>{advancedOpen ? "▾" : "▸"}</span>
            </button>
            {advancedOpen && (
              <div className="flex flex-col">
                {ADVANCED_ITEMS.map(renderItemButton)}
              </div>
            )}
          </div>
        </nav>

        {/* Live Telemetry Summary footer */}
        <div className="mt-auto border-t border-outline p-3 bg-surface-canvas font-mono text-mono-xs tabular-nums flex flex-col gap-1.5">
          <div className="flex justify-between">
            <span className="text-muted">Ambient</span>
            <span className="text-on-surface">
              {liveState ? `${liveState.ambient_c.toFixed(1)} °C` : "—"}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Top-Oil</span>
            <span className="text-on-surface">
              {liveState ? `${liveState.top_oil_c.toFixed(1)} °C` : "—"}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Solar</span>
            <span className="text-on-surface">
              {liveState ? `${liveState.solar_kw.toFixed(0)} kW` : "—"}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">BESS</span>
            <span className="text-on-surface">
              {liveState
                ? `${liveState.bess_kw > 0 ? "+" : ""}${liveState.bess_kw.toFixed(0)} kW · ${Math.round(liveState.bess_soc * 100)}%`
                : "—"}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Import</span>
            <span className="text-on-surface">
              {liveState ? `${liveState.import_kw.toFixed(0)} / 1000 kW` : "—"}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Line B / C</span>
            <span className="text-on-surface">
              {liveState
                ? `${liveState.line_b_pu.toFixed(2)} / ${liveState.line_c_pu.toFixed(2)} pu`
                : "—"}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Tank / Pump</span>
            <span className="text-on-surface">
              {liveState
                ? `${liveState.tank_m.toFixed(1)} m · ${Math.round(liveState.pump_pct * 100)}%`
                : "—"}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted">Gen / Fuel</span>
            <span className="text-on-surface">
              {liveState
                ? `${liveState.gen_active ? `${liveState.gen_kw.toFixed(0)} kW` : "OFF"} · ${liveState.gen_fuel_hours.toFixed(1)} h`
                : "—"}
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop rail */}
      <aside className="hidden md:flex w-[208px] bg-surface border-r border-outline flex-col justify-between shrink-0">
        {railBody}
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div
            className="fixed inset-0 bg-primary/50"
            aria-hidden="true"
            onClick={onCloseMobile}
          />
          <aside
            aria-label="Mobile navigation"
            className="relative z-10 w-[260px] max-w-[82vw] h-full bg-surface border-r border-outline flex flex-col"
          >
            <div className="px-4 py-3 border-b border-outline flex items-center justify-between bg-surface-canvas">
              <span className="font-mono text-mono-sm font-semibold uppercase">
                Navigation
              </span>
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="Close navigation menu"
                className="px-2.5 py-1 rounded border border-outline bg-surface font-mono text-mono-xs"
              >
                ✕
              </button>
            </div>
            {railBody}
          </aside>
        </div>
      )}
    </>
  );
}
