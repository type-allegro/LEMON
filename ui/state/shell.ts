// The state of the window itself, as the main process tells it: its host, its frame, its settings.
import { create } from "zustand";
import type { AgentState, AppSettings, HostState } from "../../shared/bridge.ts";

export interface Shell {
  host: HostState;
  maximized: boolean;
  focused: boolean;
  /** The system is dark, or the brightness the main process uses now. */
  dark: boolean;
  /** Null until the main process said them. */
  settings: AppSettings | null;
  agents: AgentState[] | null;
  /** The number of the last change in the journal. */
  news: number;
  /**
   * The person closes the window and so much work started in the app runs: the page asks (10.3).
   * Null while nobody closes it.
   */
  closing: number | null;
}

export const useShell = create<Shell>(() => ({
  host: { state: "starting" },
  maximized: false,
  focused: true,
  dark: false,
  settings: null,
  agents: null,
  news: 0,
  closing: null,
}));

/** Whether something can be changed now: without the host only the last state is there (14.1). */
export const hostReady = (shell: Shell = useShell.getState()): boolean =>
  shell.host.state === "ready";
export const useHostReady = (): boolean => useShell(hostReady);
