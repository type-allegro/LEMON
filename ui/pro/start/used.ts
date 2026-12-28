// When the person used a file, a task, a function or a command last, for the order in the finder
// (docs/desktop.md section 12.6). It is kept while the window is open. What the agents did is in the
// recorded events, so it is not kept a second time (calc/tasks.ts).
import { usePro, type Selected } from "../state.ts";
import { useView } from "../../state/view.ts";
import type { Used } from "./calc/find.ts";

type Kind = "file" | "task" | "function" | "command";

/** By the project and the kind. The key of a thing alone is looked up for every file with every word. */
const times = new Map<string, Map<string, number>>();

/** A command is the same in every project, everything else belongs to one. */
const placeOf = (kind: Kind) =>
  kind === "command" ? kind : `${kind} ${useView.getState().project}`;

export function markUsed(kind: Kind, key: string): void {
  const place = placeOf(kind);
  const own = times.get(place) ?? new Map<string, number>();
  times.set(place, own.set(key, Date.now()));
}

export function usedAt(kind: Kind): Used {
  const own = times.get(placeOf(kind));
  return (key) => own?.get(key) ?? 0;
}

const note = (selected: Selected | null) => {
  if (selected?.kind === "file") markUsed("file", selected.path);
  if (selected?.kind === "task") markUsed("task", selected.key);
};

/** Takes note of what is selected anywhere in the workbench. Returns how to stop. */
export const startUsed = (): (() => void) =>
  usePro.subscribe((now, before) => {
    if (now.selected !== before.selected) note(now.selected);
  });
