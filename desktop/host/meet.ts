// Which host a window works with (docs/desktop.md section 3.3). Pure.
import { compareVersions } from "./version.ts";

/** The number of the contract this window speaks. */
export const CONTRACT = 1;

/** The host a window came with. */
export interface Own {
  version: string;
  /** The size and the time of its program, null when there is none. */
  build: string | null;
}

export interface Met {
  version: string;
  /** Absent from a host that is older than the number. */
  app?: number;
  /** As in `Own`. Absent from a host that is older than the field, null from one that cannot tell. */
  build?: string | null;
}

/**
 * What to do with the host that runs. `own`: it is this window's version. `use`: a newer one that
 * the window can work with. `replace`: an older one without work. `later`: an older one that the
 * window works with until its work is over. The last two are the problems of section 14.3.
 */
export type Meeting = "own" | "use" | "replace" | "later" | "newerHost" | "olderHost";

/** Whether the host that runs gives way to the window's: an older version, or another build of the same. */
export function isOlder(window: Own, host: Met): boolean {
  const order = compareVersions(host.version, window.version);
  if (order !== 0) return order < 0;
  return window.build !== null && host.build !== null && host.build !== window.build;
}

/** `works`: work that was started in the app runs on it. */
export function meet(window: Own, host: Met, works: boolean): Meeting {
  const speaks = host.app === CONTRACT;
  if (isOlder(window, host)) {
    if (!works) return "replace";
    return speaks ? "later" : "olderHost";
  }
  if (!speaks) return "newerHost";
  return compareVersions(host.version, window.version) > 0 ? "use" : "own";
}
