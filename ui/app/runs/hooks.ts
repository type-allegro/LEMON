import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { useApp, useAppStore } from "../context";
import { unavailable } from "./model";
import { runsFor, type Runs, type RunsStore } from "./state";

/** The runs store that belongs to the app store of the surrounding AppProvider. */
export function useRunsStore(): RunsStore {
  return runsFor(useAppStore());
}

/** Reads one slice of the runs state. The selector must return a primitive or a stable reference. */
export function useRuns<T>(selector: (runs: Runs) => T): T {
  return useStore(useRunsStore(), selector);
}

/** Why the host cannot be asked now (no runs, away, not connected, no project), or null. */
export function useUnavailable(needs: { project?: boolean } = {}): string | null {
  return useApp((app) => unavailable(app, needs));
}

/** The value after it stayed the same for `ms`. The first value is returned at once. */
export function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
