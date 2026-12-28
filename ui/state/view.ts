// What the person sees and typed (docs/desktop.md section 10.4). It stands apart from the screens,
// so Lite and Pro show the same project, the same request and the same half-written answer.
import { useCallback } from "react";
import { create } from "zustand";
import type { AppSettings, Mode } from "../../shared/bridge.ts";
import { keep, notKept } from "./keep.ts";
import { useShell } from "./shell.ts";

/** Where a view was left: a scroll place, or the corner and the size of a map. */
export interface Place {
  x: number;
  y: number;
  zoom?: number;
}

export interface View {
  mode: Mode;
  project: string | null;
  /** The request the person opened; null for the oldest. */
  request: string | null;
  /** A page over the window. */
  over: "settings" | null;
  /** Text in a field that was not sent, by the name of the field, such as `reason:<request>`. */
  typed: Record<string, string>;
  /** The size of each panel in pixels, `false` when it is closed. */
  panels: Record<string, number | false>;
  /** The size a closed panel had. */
  sizes: Record<string, number>;
  places: Record<string, Place>;
  zoom: number;

  setMode: (mode: Mode) => void;
  showProject: (project: string, request?: string | null) => void;
  openRequest: (request: string | null) => void;
  setOver: (over: View["over"]) => void;
  /** An empty text forgets the field. */
  type: (field: string, text: string) => void;
  setPanel: (name: string, size: number | false) => void;
  /** Closes a panel, or opens it with the size it had, `first` when it never had one. */
  togglePanel: (name: string, first: number) => void;
  setPlace: (name: string, place: Place) => void;
}

export const useView = create<View>((set, get) => ({
  mode: "lite",
  project: null,
  request: null,
  over: null,
  typed: {},
  panels: {},
  sizes: {},
  places: {},
  zoom: 1,

  setMode: (mode) => changeSettings({ mode }),
  showProject(project, request = null) {
    if (project === get().project && request === null) return set({ over: null });
    set({ request, over: null });
    if (project !== get().project) changeSettings({ project });
  },
  openRequest: (request) => set({ request }),
  setOver: (over) => set({ over }),
  type(field, text) {
    const { [field]: _before, ...typed } = get().typed;
    set({ typed: text === "" ? typed : { ...typed, [field]: text } });
  },
  setPanel(name, size) {
    if (size !== false) set({ sizes: { ...get().sizes, [name]: size } });
    changeSettings({ panels: { ...get().panels, [name]: size } }, true);
  },
  togglePanel(name, first) {
    const { panels, sizes, setPanel } = get();
    const now = panels[name] ?? first;
    if (now !== false) set({ sizes: { ...sizes, [name]: now } });
    setPanel(name, now === false ? (sizes[name] ?? first) : false);
  },
  setPlace: (name, place) => set({ places: { ...get().places, [name]: place } }),
}));

/** The settings the view shows itself. */
function show({ mode, project, panels, zoom }: Partial<AppSettings>): void {
  useView.setState({
    ...(mode !== undefined && { mode }),
    ...(project !== undefined && { project }),
    ...(panels !== undefined && { panels }),
    ...(zoom !== undefined && { zoom }),
  });
}

/** Changes settings: on the screen at once, and kept by the main process. */
export function changeSettings(change: Partial<AppSettings>, later = false): void {
  const { settings } = useShell.getState();
  if (settings) useShell.setState({ settings: { ...settings, ...change } });
  show(change);
  keep(change, later);
}

/** Takes the settings the main process says, except those the person changed since. */
export function takeSettings(said: AppSettings): void {
  const settings = { ...said, ...notKept() };
  useShell.setState({ settings });
  show(settings);
}

/** The text of a field that is not sent yet, and how to change it. It survives a change of the mode. */
export function useTyped(field: string): [text: string, type: (text: string) => void] {
  const text = useView((view) => view.typed[field] ?? "");
  const type = useCallback((next: string) => useView.getState().type(field, next), [field]);
  return [text, type];
}

/** Where a view was left. Reading it does not draw the view again while it moves. */
export function usePlace(
  name: string,
): [place: Place | undefined, keepPlace: (place: Place) => void] {
  const keepPlace = useCallback((place: Place) => useView.getState().setPlace(name, place), [name]);
  return [useView.getState().places[name], keepPlace];
}
