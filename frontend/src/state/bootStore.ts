/**
 * Boot store — tracks real boot task completion for the BootScreen progress bar.
 *
 * Tasks (in order): fonts → routes → assets → health → state → ws
 * Each task is marked done by the Layout/App as the corresponding real work
 * finishes. Never a fake timer.
 */

import { create } from "zustand";

type BootTask = "fonts" | "routes" | "assets" | "health" | "state" | "ws";

const TASK_ORDER: BootTask[] = ["fonts", "routes", "assets", "health", "state", "ws"];

interface BootState {
  done: BootTask[];
  error: string | null;
  markTask: (task: BootTask) => void;
  setError: (err: string | null) => void;
  reset: () => void;
  progress: () => number;
}

export const useBootStore = create<BootState>((set, get) => ({
  done: [],
  error: null,

  markTask: (task) => set((state) => {
    if (state.done.includes(task)) return state;
    return { done: [...state.done, task] };
  }),

  setError: (err) => set({ error: err }),

  reset: () => set({ done: [], error: null }),

  progress: () => (get().done.length / TASK_ORDER.length) * 100,
}));
