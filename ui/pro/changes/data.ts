// What the parts of this folder read together: the set on screen, its files, and the name of a copy.
import { useMemo } from "react";
import { create } from "zustand";
import type { ChangeSet } from "../../../shared/app.ts";
import type { ChangeScope } from "../../../shared/changes.ts";
import { useLoaded } from "../../state/loaded.ts";
import { useTyped, useView } from "../../state/view.ts";
import { copiesOf, useChanges, useRecorded, useRuns, type Copy } from "../data/index.ts";
import { usePro, type Selected } from "../state.ts";
import { eventOf, trackKeyOf, type Timeline } from "../timeline/calc/index.ts";
import { isBy, keyOf, shownOf, type Shown, type Who } from "./calc.ts";
import { useShared } from "./texts.ts";

/** Whose changes are listed. Another project begins with everything. */
export const useWho = create<{ who: Who }>(() => ({ who: "all" }));
useView.subscribe((now, before) => {
  if (now.project !== before.project) useWho.setState({ who: "all" });
});

/** Side by side or in one column, the same for every set while the window is open. */
export function useSplit(): [split: boolean, choose: (split: boolean) => void] {
  const [text, type] = useTyped("changes:split");
  return [text !== "", (split) => type(split ? "yes" : "")];
}

const listed = (sets: readonly ChangeSet[], who: Who) =>
  sets.filter((set) => isBy(who, set)).map((set) => ({ id: keyOf(set), set }));

/** The sets of the day with the filter, the newest first. */
export function useSets(): readonly { id: string; set: ChangeSet }[] {
  const sets = useChanges((changes) => changes.sets);
  const who = useWho((look) => look.who);
  return useShared(useMemo(() => listed(sets, who), [sets, who]));
}

/** An event is shown by the task it belongs to. */
function chosenIn(model: Timeline, selected: Selected | null): Selected | null {
  if (selected?.kind !== "event") return selected;
  const event = eventOf(model, selected.id);
  const key = event && trackKeyOf(event, new Set(model.plan?.steps.map(({ id }) => id)));
  return key === null ? null : { kind: "task", key };
}

/** What is on screen: the choice of the person, else the newest set. Null without any. */
export function useShown(): Shown | null {
  const selected = usePro((pro) => pro.selected);
  const all = useChanges((changes) => changes.sets);
  const [newest] = useSets();
  const model = useRecorded((recorded) => (selected?.kind === "event" ? recorded.model : null));
  const chosen = model ? chosenIn(model, selected) : selected;
  const sets = chosen?.kind === "task" ? all : newest ? [newest.set] : [];
  return useShared(shownOf(chosen, sets));
}

/** The project whose changes are asked for, once its events are known. */
export const useProject = (): string | null =>
  useRecorded(({ project, state }) => (state === "loading" ? null : project));

/** The files of a scope with their edits, asked for again when something changed files. */
export function useFiles(scope: ChangeScope | null) {
  const project = useProject();
  const changed = useRecorded((recorded) => recorded.changed);
  return useLoaded("changes.list", project && scope ? { workspace: project, scope } : null, {
    changed,
  });
}

/** The copy of an agent in its Run, null when it is gone. */
export function useCopyOf(run: string | null, letter: string | null): Copy | null {
  const runs = useRuns().data?.runs;
  return useMemo(
    () => copiesOf(runs ?? []).find((copy) => copy.run === run && copy.letter === letter) ?? null,
    [runs, run, letter],
  );
}
