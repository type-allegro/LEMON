// How busy a computer is while the scenario runs: the CPU time of the whole computer, all processors
// and every program on it, in percent. A time of desktop.md is read beside it.
import { cpus } from "node:os";

const EVERY_MS = 2000;

const total = () => {
  let idle = 0;
  let all = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    all += Object.values(times).reduce((sum, ms) => sum + ms, 0);
  }
  return { idle, all };
};

/** Starts to look. `samples` grows by `{ at, busy }`, `busy` in percent since the one before. */
export function watchLoad(everyMs = EVERY_MS) {
  const samples = [];
  let last = total();
  const timer = setInterval(() => {
    const now = total();
    const all = now.all - last.all;
    if (all > 0)
      samples.push({
        at: Date.now(),
        busy: Math.round((1 - (now.idle - last.idle) / all) * 100),
      });
    last = now;
  }, everyMs);
  timer.unref();
  return { samples, processors: cpus().length, stop: () => clearInterval(timer) };
}

/**
 * The mean and the highest load between two times. A span shorter than the time between two samples
 * has the one that covers it; null when nothing was sampled there.
 */
export function loadBetween(samples, from, to) {
  const inside = samples.filter((s) => s.at >= from && s.at - EVERY_MS <= to);
  if (inside.length === 0) return null;
  const busy = inside.map((s) => s.busy);
  return {
    mean: Math.round(busy.reduce((sum, b) => sum + b, 0) / busy.length),
    highest: Math.max(...busy),
  };
}
