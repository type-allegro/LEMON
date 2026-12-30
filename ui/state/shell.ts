// The state of the window itself, as the main process tells it: its host, its frame, its settings.
import { create } from "zustand";
import type { Far, PairOffer } from "../../shared/app.ts";
import type {
  AgentState,
  AppSettings,
  Computer,
  HostState,
  Reminder,
  UpdateState,
} from "../../shared/bridge.ts";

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
   * The person closes the window while so much work started in the app runs, or so many files have
   * text that is not saved: the page asks (10.3). Null while nobody closes it.
   */
  closing: { running: number; unsaved: number } | null;
  /** What is known of a newer version (docs/inside.md section 10). */
  update: UpdateState;
  /** The paired computers (docs/inside.md section 9.2). */
  computers: Computer[];
  /** This computer is shown to another one. Null while no offer is open. */
  offer: PairOffer | null;
  /** The name this computer has on the others (section 9.3), null until its host said its key. */
  self: Far | null;
  /** The last news of a paired computer. Each is an object of its own, also with the same number. */
  farNews: { computer: string; seq: number } | null;
  /** The notifications that wait for the end of a usage limit (docs/inside.md section 10). */
  reminders: Reminder[];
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
  update: { state: "none" },
  computers: [],
  offer: null,
  self: null,
  farNews: null,
  reminders: [],
}));

/** Whether something can be changed now: without the host only the last state is there (14.1). */
export const hostReady = (shell: Shell = useShell.getState()): boolean =>
  shell.host.state === "ready";
export const useHostReady = (): boolean => useShell(hostReady);
