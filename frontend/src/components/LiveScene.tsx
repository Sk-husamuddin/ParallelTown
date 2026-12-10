/**
 * LiveScene — live 3D town scene inside Playground.
 *
 * Does NOT subscribe to 1 Hz state ticks — only checks whether initial state
 * exists (`hasState` boolean), so <Viewport> and <Canvas> render once and never
 * reset camera/controls on WebSocket ticks.
 */

import { useEffect, useRef, useState } from "react";
import { Viewport, type FocusCommand } from "@/scene/Viewport";
import { useAppStore } from "@/state/store";

export function LiveScene() {
  const hasState = useAppStore((s) => s.state !== null);
  const cameraFocusRequest = useAppStore((s) => s.cameraFocusRequest);
  const initialStateRef = useRef(useAppStore.getState().state);
  if (hasState && !initialStateRef.current) {
    initialStateRef.current = useAppStore.getState().state;
  }

  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [focusCommand, setFocusCommand] = useState<FocusCommand | null>(null);

  useEffect(() => {
    if (!cameraFocusRequest) return;
    setFocusCommand((prev) => ({
      presetId: cameraFocusRequest.presetId,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  }, [cameraFocusRequest]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setSize((prev) =>
          prev.w === Math.round(rect.width) && prev.h === Math.round(rect.height)
            ? prev
            : { w: Math.round(rect.width), h: Math.round(rect.height) },
        );
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full bg-viewport-dark overflow-hidden"
    >
      {hasState ? (
        <Viewport
          index={7}
          tileId="LIVE"
          state={initialStateRef.current}
          selected={false}
          isVetoed={false}
          verdict="approved"
          tileWidth={size.w}
          tileHeight={size.h}
          liveMode={true}
          focusCommand={focusCommand}
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center text-xs font-mono text-[#64748B]">
          Waiting for live state…
        </div>
      )}
    </div>
  );
}
