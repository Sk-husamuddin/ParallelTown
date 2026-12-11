/**
 * Sidebar — 208px Labelled Left Navigation Rail matching Stitch design blueprints.
 *
 * - White surface (#FFFFFF) with 1px right outline (#D8D8D2)
 * - Active item marked by a 3px Signal Orange (#FF4D00) left rule & #F4F4F0 fill
 * - Live Telemetry Summary footer pinned cleanly above Developer diagnostics
 * - Keyboard navigable (role="menuitem")
 */

import { useEffect, useState } from "react";
import { useAppStore } from "@/state/store";

type SidebarItem =
  | "playground"
  | "decision-story"
  | "agent-thinking"
  | "futures"
  | "physics-lab"
  | "audit-replay"
  | "scenarios"
  | "developer";

interface SidebarProps {
  active: SidebarItem;
  onSelect: (item: SidebarItem) => void;
}

const ITEMS: { id: SidebarItem; label: string; desc: string }[] = [
  {
    id: "playground",
    label: "Playground",
    desc: "Live 3D town twin, hazard triggers & operator decisions",
  },
  {
    id: "decision-story",
    label: "Decision Story",
    desc: "Guided 7-stage plain-English walkthrough of the crisis plan",
  },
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
    desc: "API health, Groq LLM configuration, system states & raw telemetry",
  },
];

export function Sidebar({ active, onSelect }: SidebarProps) {
  const [windowWidth, setWindowWidth] = useState(
    typeof window !== "undefined" ? window.innerWidth : 1366,
  );
  const [expanded, setExpanded] = useState(true);
  const liveState = useAppStore((s) => s.state);

  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      setWindowWidth(w);
      setExpanded(w >= 960);
    };
    window.addEventListener("resize", onResize);
    onResize();
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const narrow = windowWidth < 960;
  const showLabels = expanded || !narrow;

  const handleKeyDown = (e: React.KeyboardEvent, item: SidebarItem) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(item);
    }
  };

  return (
    <aside
      className={`bg-surface border-r border-outline flex flex-col justify-between shrink-0 transition-all duration-panel-toggle ${
        showLabels ? "w-[208px]" : "w-[64px]"
      }`}
    >
      <div className="flex-1 flex flex-col overflow-y-auto">
        <nav className="flex flex-col py-2" aria-label="Primary">
          {ITEMS.filter((i) => i.id !== "developer").map((item) => {
            const isActive = active === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelect(item.id)}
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
                {showLabels ? (
                  <span className="truncate">{item.label}</span>
                ) : (
                  <span className="font-mono text-mono-xs uppercase mx-auto">
                    {item.label.slice(0, 2)}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Live Telemetry Summary pinned in rail footer per Stitch 01_playground */}
        {showLabels && (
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
        )}
      </div>

      {/* Bottom: Developer & States + Narrow Toggle */}
      <div className="border-t border-outline">
        {ITEMS.filter((i) => i.id === "developer").map((item) => {
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              onKeyDown={(e) => handleKeyDown(e, item.id)}
              role="menuitem"
              aria-selected={isActive}
              title={item.desc}
              className={`relative w-full flex items-center gap-2.5 px-4 py-2.5 text-left text-label-md transition-colors duration-state-change ${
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
              {showLabels ? (
                <span className="truncate">{item.label}</span>
              ) : (
                <span className="font-mono text-mono-xs uppercase mx-auto">DEV</span>
              )}
            </button>
          );
        })}

        {narrow && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="w-full py-2 border-t border-outline bg-surface-canvas font-mono text-mono-xs text-muted hover:text-on-surface"
            title={expanded ? "Collapse navigation rail" : "Expand navigation rail"}
          >
            {expanded ? "◀" : "▶"}
          </button>
        )}
      </div>
    </aside>
  );
}
