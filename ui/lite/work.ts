// Everything the map and the narrow list draw, read from what the host said (docs/desktop.md 9.1).
import { useLayoutEffect, useMemo, useState } from "react";
import type { AppEvent, AppRequest, Call } from "../../shared/app.ts";
import type { Tool } from "../../shared/journal.ts";
import type { Plan } from "../../shared/plan.ts";
import { useNow } from "../base/now.ts";
import { openRequests, useData, usePlan } from "../state/data.ts";
import { useLoaded } from "../state/loaded.ts";
import { share } from "../state/share.ts";
import { useView } from "../state/view.ts";
import { DEEDS, instructions, mainCall, type Instruction } from "./instructions.ts";
import { atWork, counted, endedCalls, onTop, waitsOn } from "./model.ts";

/** How long the header says that a plan took the place of another one. */
const REPLACED_MS = 60_000;
/** The instructions that are shown of a conversation without a plan. */
const TURNS = 50;
/** Enough to find what each of some agents did last. */
const LATEST = 50;
const NONE: readonly AppEvent[] = [];
const NOBODY: readonly Tool[] = [];

export interface Work {
  project: string | null;
  /** Undefined until the host was asked for it. */
  plan: Plan | null | undefined;
  /** The heading: the plan's, or that of the conversation. Null while nothing is known. */
  title: string | null;
  /** What waits on each step, and the step of the request on top. */
  waits: ReadonlyMap<string, AppRequest>;
  asking: string | null;
  ended: ReadonlySet<string>;
  /** What the person asked for, when there is no plan. */
  turns: readonly Instruction[];
  /** Why what was asked for could not be read, with the way to ask once more. */
  unread: ReturnType<typeof useAsked>["unread"];
  /** How much of the first lines is read; null when all is. */
  reading: number | null;
  replaced: string | null;
  goesOn: readonly Tool[];
}

/** The title of the plan before, for a while after another one took its place in the project. */
function useReplaced(project: string | null, plan: Plan | null | undefined): string | null {
  const [seen, setSeen] = useState({ project, plan, title: null as string | null, at: 0 });
  if (seen.plan !== plan || seen.project !== project) {
    const { plan: before } = seen;
    const isSame = seen.project === project && before?.id === plan?.id;
    // A finished plan is not replaced: the next one follows it.
    const isReplaced =
      seen.project === project && before && plan && !isSame && before.state !== "done";
    setSeen({
      project,
      plan,
      title: isReplaced ? before.title : isSame ? seen.title : null,
      at: isReplaced ? Date.now() : seen.at,
    });
  }
  const isNew = useNow((now) => now - seen.at < REPLACED_MS);
  return isNew ? seen.title : null;
}

/** What the person asked for in a project without a plan, and what is done for it now. */
function useAsked(project: string | null, calls: readonly Call[], open: readonly AppRequest[]) {
  // An instruction and a deed come after their conversation began to work: each news can be one.
  const news = useData((data) => (project === null ? 0 : data.seq));
  const asks = (kinds: AppEvent["kind"][], limit: number) =>
    project === null ? null : { project, kinds, limit };
  const prompts = useLoaded("app.events", asks(["prompt"], TURNS), { changed: news });
  const deeds = useLoaded("app.events", asks([...DEEDS], LATEST), { changed: news });
  const [kept] = useState((): { turns: readonly Instruction[] } => ({ turns: [] }));
  const turns = useMemo(() => {
    const next = instructions(prompts.data?.events ?? NONE, calls, open, deeds.data?.events);
    return (kept.turns = share(kept.turns, next));
  }, [kept, prompts.data, deeds.data, calls, open]);
  return { turns, unread: prompts.state === "failed" ? prompts : null };
}

export function useWork(): Work {
  const project = useView((view) => view.project);
  const chosen = useView((view) => view.request);
  const plan = usePlan((one) => one);
  const every = useData((data) => data.calls);
  const open = useData(openRequests);
  const calls = useMemo(() => every.filter((call) => call.project === project), [every, project]);

  const asked = useAsked(plan === null ? project : null, calls, open);

  const waits = useMemo(() => waitsOn(open, project ?? ""), [open, project]);
  const top = onTop(open, chosen);
  const ended = useMemo(() => endedCalls(calls), [calls]);
  // An older host called a plan done that had only dropped steps left (8.3).
  const isDone = plan?.state === "done" && counted(plan) > 0;
  const goesOn = useMemo(() => {
    const works = isDone ? atWork(calls, open) : NOBODY;
    return works.length > 0 ? works : NOBODY;
  }, [calls, open, isDone]);
  const parts = calls.flatMap(({ reading }) => (reading === null ? [] : [reading]));

  return {
    project,
    plan,
    title: plan ? plan.title : plan === null ? (mainCall(calls)?.title ?? "") : null,
    waits,
    asking: top?.project === project ? top.step : null,
    ended,
    ...asked,
    reading: parts.length > 0 ? Math.min(...parts) : null,
    replaced: useReplaced(project, plan),
    goesOn,
  };
}

/** The size of an element, now and after each change. Null until it is there. */
export function useSize(element: HTMLElement | null): { width: number; height: number } | null {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  // Before the first picture: a map that is drawn twice would be seen to jump.
  useLayoutEffect(() => {
    if (!element) return;
    const read = () => {
      const { offsetWidth: width, offsetHeight: height } = element;
      setSize((now) => (now?.width === width && now.height === height ? now : { width, height }));
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(element);
    return () => watch.disconnect();
  }, [element]);
  return size;
}
