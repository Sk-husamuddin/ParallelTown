/**
 * PageLoader — flat Swiss-Grid loading & error panel per Stitch 10_system_states.
 * Loading state renders SolarLoader as the loading screen.
 */

import { useEffect, useState, useRef } from "react";
import SolarLoader from "@/components/ui/solar-loader";

interface PageLoaderProps {
  page: string;
  pending: boolean;
  error: Error | null;
  onRetry: () => void;
  children?: JSX.Element;
}

const MIN_VISIBILITY_MS = 250;

export function PageLoader({
  page,
  pending,
  error,
  onRetry,
  children,
}: PageLoaderProps) {
  const [visible, setVisible] = useState(false);
  const [showError, setShowError] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (pending && !visible) {
      setVisible(true);
      timerRef.current = window.setTimeout(() => {
        if (!pending) setVisible(false);
      }, MIN_VISIBILITY_MS);
    } else if (!pending && visible) {
      setVisible(false);
    }
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [pending, visible]);

  useEffect(() => {
    if (error && !showError) {
      setShowError(true);
      setVisible(false);
    }
  }, [error, showError]);

  if (showError) {
    return (
      <div className="flex-1 bg-surface-canvas text-on-surface flex items-center justify-center p-6">
        <div className="bg-surface border border-veto-red rounded p-6 max-w-md w-full flex flex-col gap-4">
          <span className="font-mono text-mono-sm font-semibold text-veto-text uppercase">
            FAILED TO LOAD // {page}
          </span>
          <p className="font-body text-body-sm text-veto-text">
            {error instanceof Error ? error.message : "Failed to load module"}
          </p>
          <button
            type="button"
            onClick={onRetry}
            className="self-start px-4 py-2 rounded bg-primary text-on-primary font-mono text-mono-xs uppercase"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!visible) return children ?? null;

  return (
    <div className="flex-1 bg-surface-canvas text-on-surface flex items-center justify-center p-6">
      <div className="bg-surface border border-outline rounded p-6 max-w-md w-full flex flex-col items-center text-center gap-3">
        <span className="font-mono text-mono-sm font-semibold text-cobalt-blue uppercase">
          LOADING // {page}
        </span>
        <SolarLoader size={28} speed={1.5} className="mt-4" />
      </div>
    </div>
  );
}
