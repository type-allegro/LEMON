// What the bar at the bottom says of the work (docs/desktop.md section 12.11), now or at an earlier
// time (12.9).
import type { AppEvent } from "../../../shared/app.ts";
import { formatNumber } from "../../l10n/index.ts";
import { checksAt, goingAt, type Timeline } from "../timeline/calc/index.ts";

/** The checks of the project that ended last, now or before `at`: the same rule for both. */
export const lastChecks = (model: Timeline, at: number | null): AppEvent | null =>
  checksAt(model, at ?? Infinity);

/** How many tasks wait or go on. */
export const tasksAt = (model: Timeline, now: number, at: number | null): number =>
  goingAt(model, { now, at });

/** A large number in few letters: `830k` and `1.2M`, `83만` and `120만`. */
export const shortNumber = (value: number): string =>
  formatNumber(value, { notation: "compact", maximumFractionDigits: 1 }).replace("K", "k");
