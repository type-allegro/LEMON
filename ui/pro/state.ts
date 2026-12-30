// What the person chose in the workbench (docs/desktop.md chapter 12). It stands apart from the parts,
// so that the tree, the map, the timeline and the properties speak of the same thing, and it survives
// a change of the mode. Another project begins with everything as it is at first, except the layers.
import { create } from "zustand";
import type { RevertTarget } from "../../shared/changes.ts";
import type { Tool } from "../../shared/journal.ts";
import { useView } from "../state/view.ts";
import type { Layer } from "./map/calc/marks.ts";

/** `compare`: the results of two agents side by side, a tab that can be closed. */
export type CentreTab = "map" | "changes" | "decisions" | "compare";

/**
 * A task is its track in the timeline: `step:<id>`, `prompt:<event>`, `call:<conversation>` or
 * `own`. A set of changes has the same name (`ChangeSet.task`), so choosing a set chooses its track.
 */
export type Selected =
  | { kind: "file"; path: string }
  /**
   * `path`: the file of the set whose lines are on screen. `run`: the set is what this Run changed,
   * in its copies while it goes on, in the project after it was applied. `letter`: only the copy of
   * this agent.
   */
  | { kind: "task"; key: string; path?: string; run?: string; letter?: string }
  | { kind: "decision"; id: number }
  | { kind: "event"; id: number };

/** The window over the workbench. */
export type Dialog =
  /**
   * A new task, begun from the menu of a file or from the project's. `both`: a copy for each.
   * `words`: what its field begins with. `base`: the branch its copy begins at (docs/inside.md 8).
   */
  | { kind: "task"; file?: string; agent?: Tool | "both"; words?: string; base?: string }
  | { kind: "apply"; run: string }
  | { kind: "undo"; target: RevertTarget }
  /** The plans that were replaced or finished. */
  | { kind: "plans" };

/** A file that several agents of a Run changed in different ways. */
export interface Compared {
  run: string;
  path: string;
}

export interface Pro {
  tab: CentreTab;
  side: "requests" | "properties";
  bottom: "timeline" | "events";
  /** Below 760 px one of the two is on screen. */
  front: "side" | "centre";
  selected: Selected | null;
  /** The file whose versions are compared (12.10), while its tab is there. */
  compared: Compared | null;
  /** The file whose change history the tab of changes shows. */
  history: string | null;
  layers: ReadonlySet<Layer>;
  /** The earlier time that is shown (12.9), null for now. */
  at: number | null;
  /** The playhead runs from `at` towards now. */
  playing: boolean;
  dialog: Dialog | null;
  finding: boolean;
}

const FIRST: Pro = {
  tab: "map",
  side: "requests",
  bottom: "timeline",
  front: "side",
  selected: null,
  compared: null,
  history: null,
  layers: new Set<Layer>(["activity", "changes"]),
  at: null,
  playing: false,
  dialog: null,
  finding: false,
};

export const usePro = create<Pro>(() => FIRST);

useView.subscribe((now, before) => {
  if (now.project !== before.project)
    usePro.setState({ ...FIRST, layers: usePro.getState().layers }, true);
});

const set = (change: Partial<Pro>): void => usePro.setState(change);

/** A click on a file anywhere: its properties. */
export const selectFile = (path: string): void =>
  set({ selected: { kind: "file", path }, side: "properties" });
/** Its menu was opened: it is marked and nothing else changes. */
export const markFile = (path: string): void => set({ selected: { kind: "file", path } });
export const selectTask = (key: string): void =>
  set({ selected: { kind: "task", key }, side: "properties" });
export const selectEvent = (id: number): void => set({ selected: { kind: "event", id } });
export const selectDecision = (id: number): void =>
  set({ selected: { kind: "decision", id }, side: "properties" });
/** Nothing is selected: the open request says what is marked (focus.ts). */
export const selectNothing = (): void => set({ selected: null });

export const chooseTab = (tab: CentreTab): void => set({ tab, front: "centre" });
export const chooseSide = (side: Pro["side"]): void => set({ side, front: "side" });
/** An open request, among the others at the right. */
export const showRequest = (request: string): void => {
  useView.getState().openRequest(request);
  chooseSide("requests");
};
export const chooseBottom = (bottom: Pro["bottom"]): void => set({ bottom });

/** The changes of a task, at one of its files; with `of` those of its Run or of one copy of it. */
export const openChanges = (
  key: string,
  path?: string,
  of: { run?: string; letter?: string } = {},
): void =>
  set({
    tab: "changes",
    front: "centre",
    history: null,
    selected: { kind: "task", key, path, ...of },
    side: "properties",
  });
/** Every set of changes that has the file. */
export const openHistory = (path: string): void =>
  set({ tab: "changes", front: "centre", history: path, selected: { kind: "file", path } });
/** The changes of the day stand in its place again. */
export const closeHistory = (): void => set({ history: null });
export const openDecisions = (id?: number): void => {
  set({ tab: "decisions", front: "centre" });
  if (id !== undefined) selectDecision(id);
};
/** The tab with the versions of a file is there, and comes forward only when the person asked. */
export const offerCompare = (compared: Compared): void => set({ compared });
export const openCompare = (compared: Compared): void =>
  set({ tab: "compare", front: "centre", compared });
export const closeCompare = (): void =>
  set({ compared: null, ...(usePro.getState().tab === "compare" && { tab: "map" }) });

export function setLayer(layer: Layer, on: boolean): void {
  const layers = new Set(usePro.getState().layers);
  if (on) layers.add(layer);
  else layers.delete(layer);
  set({ layers });
}
/** The map with everything that uses the file. */
export function showReach(path: string): void {
  selectFile(path);
  chooseTab("map");
  setLayer("reach", true);
}

/** Shows the project as it was at `at`; null goes back to now. */
export const showAt = (at: number | null): void => set({ at, playing: false });
/** Runs from the time that is shown towards now. */
export const play = (on: boolean): void => set({ playing: on && usePro.getState().at !== null });
/** The playhead at the moment it has reached while it runs; showAt would stop it. */
export const playTo = (at: number): void => set({ at });

export const openDialog = (dialog: Dialog): void => set({ dialog, finding: false });
export const closeDialog = (): void => set({ dialog: null });
export const setFinding = (finding: boolean): void => set({ finding });
