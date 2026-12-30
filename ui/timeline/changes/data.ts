// What the tab of the changes asks the host for: the sets of the day on screen, or of the day of the
// earlier moment that is looked at (docs/desktop.md section 12.7), with those of the paired computers
// among them (docs/canvas-timeline.md section 15.3).
import { useEffect, useMemo, useState } from "react";
import type { Call, ChangeSet } from "../../../shared/app.ts";
import type { Problem } from "../../bridge.ts";
import { useNow } from "../../base/now.ts";
import { changes, readAgain, readBack, useRecorded } from "../../pro/data/recorded.ts";
import type { Span } from "../../pro/changes/calc.ts";
import { byTime } from "../../pro/timeline/calc/events.ts";
import {
  dayStart,
  taskOf,
  trackOf,
  type Timeline as Model,
} from "../../pro/timeline/calc/index.ts";
import { currentMoment } from "../../pro/timeline/moment.ts";
import { useScene } from "../../scene/use.ts";
import { openRequests, useData } from "../../state/data.ts";
import { useLoaded } from "../../state/loaded.ts";
import { share } from "../../state/share.ts";
import { useTimeline } from "../state.ts";
import { inOrder, lastChange, type DaySet } from "./sets.ts";
import { useSetsThere, type Missing } from "./there.ts";

/** `until` is that of this computer; a set of a paired one has its own (`DaySet.far`). */
interface Told extends Span {
  project: string;
  /** The oldest first. */
  sets: readonly DaySet[];
}

export interface Day {
  /** The last answer. It stays while another one is on its way. */
  told: Told | null;
  /** Why there is none. */
  problem: Problem | null;
  again: () => void;
  /** The folders of paired computers whose sets could not be read. */
  missing: readonly Missing[];
}

/** Keeps the events of the project new while a tab is on screen that shows them. */
export const useEvents = (): void => {
  useScene("events", (scene) => scene !== null);
};

export function useDay(): Day {
  const at = useTimeline((chosen) => chosen.at);
  const today = useNow(() => dayStart(currentMoment()));
  const since = at === null ? today : dayStart(at);
  const project = useRecorded((recorded) => recorded.project);
  const changed = useRecorded((recorded) => recorded.changed);
  const state = useRecorded((recorded) => recorded.state);
  const failed = useRecorded((recorded) => (recorded.state === "failed" ? recorded.problem : null));
  const until = useRecorded(({ model }) =>
    at === null ? null : lastChange(model.events, changes, since, at),
  );
  // The events of an earlier day may not have been read yet.
  useEffect(() => readBack(since), [since, project]);

  const isKnown = project !== null && state === "ready";
  /** Nothing was changed on that day by then, so there is nothing to ask. */
  const isBefore = at !== null && until === null;
  const { data, problem, again } = useLoaded(
    "app.changes",
    isKnown && !isBefore ? { project, since, ...(until !== null && { until }) } : null,
    { changed },
  );
  const { sets: far, missing } = useSetsThere(isKnown ? project : null, since, at);
  const now = useMemo((): Told | null => {
    if (!isKnown) return null;
    if (isBefore) return { project, since, until: since, sets: inOrder(far) };
    return data && { project, since, until, sets: inOrder([...far, ...data.sets]) };
  }, [isKnown, isBefore, project, since, until, data, far]);

  const [kept, keep] = useState(now);
  const told = useMemo(() => now && share(kept ?? undefined, now), [now, kept]);
  if (told && told !== kept) keep(told);
  const last = told ?? kept;
  return {
    told: last?.project === project ? last : null,
    problem: failed ?? problem,
    again: failed ? readAgain : again,
    missing,
  };
}

/** The result of work in copies waits to be put on main. */
export const useApplyWaits = (): boolean => {
  const project = useRecorded((recorded) => recorded.project);
  return useData((data) =>
    openRequests(data).some((one) => one.project === project && one.kind === "apply"),
  );
};

/** The conversation that worked on a set last. Null for the person's own edits. */
export function callOf(model: Model, { task }: Pick<ChangeSet, "task">): Call | null {
  const { kind, id } = taskOf(task);
  const last =
    kind === "call"
      ? id
      : trackOf(model, task)
          ?.lanes.flatMap(({ events }) => events.filter(({ call }) => call !== null))
          .sort(byTime)
          .at(-1)?.call;
  return model.calls.find((call) => call.id === last) ?? null;
}
