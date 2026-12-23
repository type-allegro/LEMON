/**
 * Polling of docs/remote.md section 4. The selected run's events every 2 s while the run is not
 * final, `run.list` every 5 s, both five times slower while the window is hidden, and nothing at
 * all while the host is away (the jobs check that themselves).
 */
import type { AppStore } from "../store";
import { runsFor, tuning, type RunsStore } from "./state";

const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

function every(base: () => number, job: () => Promise<void>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const arm = () => {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(() => void now(), hidden() ? base() * tuning.hiddenFactor : base());
  };
  async function now() {
    clearTimeout(timer);
    try {
      await job();
    } catch {
      // A failed read is already shown by the store. The next tick tries again.
    }
    arm();
  }
  return {
    now,
    arm,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/** Starts both loops. Returns the function that stops them. */
export function startPolling(app: AppStore, runs: RunsStore = runsFor(app)): () => void {
  const list = every(
    () => tuning.list,
    () => runs.getState().refreshList(),
  );
  const events = every(
    () => tuning.events,
    () => runs.getState().pollSelected(),
  );
  void list.now();
  void events.now();
  const visibility = () => {
    for (const loop of [list, events]) {
      // Coming back reads at once. Going away only slows the next tick down.
      if (hidden()) loop.arm();
      else void loop.now();
    }
  };
  document.addEventListener("visibilitychange", visibility);
  return () => {
    document.removeEventListener("visibilitychange", visibility);
    list.stop();
    events.stop();
  };
}
