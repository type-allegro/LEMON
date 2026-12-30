// What both views of two answers read and do (docs/canvas-timeline.md section 14): the request they
// are about, the comparison of the host, the whole text of a version, and how it is answered. How an
// answer is sent is that of the cards (ui/cards/use.ts). Of work on a paired computer all of it is
// asked for there: each request names something of it by its key (section 15.3).
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { create } from "zustand";
import type { AppRequest, Comparison, ConflictDetail } from "../../../shared/app.ts";
import type { CodeRunAgent } from "../../../shared/coderun.ts";
import type { Params } from "../../../shared/host.ts";
import { announce } from "../../base/index.ts";
import { usePlace, useReply } from "../../cards/use.ts";
import { compareTexts, type CodeLine } from "../../common/code/lines.ts";
import { agentName, clockTime } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { newestOf } from "../../pro/start/calc/work.ts";
import { useData } from "../../state/data.ts";
import { keyOf, useFar, type Place } from "../../state/far.ts";
import { useLoaded } from "../../state/loaded.ts";
import { whyNot } from "../../state/problem.ts";
import { useHostReady } from "../../state/shell.ts";
import { isAway, usePlace as usePlaceOf } from "../../where/index.ts";
import {
  othersOf,
  rowsOf,
  sidesOf,
  takenAt,
  takenOf,
  type ExampleRow,
  type Mine,
  type Side,
  type Taken,
} from "./say.ts";

// ---- the request -------------------------------------------------------------------------------

interface Seen {
  request: AppRequest;
  /** What this window answered, null while it did not. */
  mine: Mine | null;
  /** The versions as they were when one of them was taken: they go away with their work. */
  of: Comparison | null;
}

/**
 * The requests a view was opened for. One leaves the store a moment after its answer, and the view
 * stays until the person leaves it.
 */
const useSeen = create<Record<string, Seen>>(() => ({}));

const see = (id: string, change: Partial<Seen>) =>
  useSeen.setState((all) => (all[id] ? { [id]: { ...all[id], ...change } } : {}));

export interface Asked extends Seen {
  detail: ConflictDetail;
  /** It waits for an answer. */
  isOpen: boolean;
  /** Where the work is: null for this computer. While its computer is away nothing is answered. */
  place: Place | null;
}

/** The request of a view, also after it was answered. Null when nobody knows it. */
export function useAsked(id: string | null): Asked | null {
  const live = useData(({ requests }) => requests.find((request) => request.id === id));
  const seen = useSeen((all) => (id === null ? undefined : all[id]));
  const place = usePlaceOf(id);
  useEffect(() => {
    if (!live) return;
    const known = useSeen.getState()[live.id];
    if (known) see(live.id, { request: live });
    else useSeen.setState({ [live.id]: { request: live, mine: null, of: null } });
  }, [live]);
  const request = live ?? seen?.request;
  if (request?.detail.kind !== "conflict") return null;
  return {
    ...{ request, detail: request.detail, mine: seen?.mine ?? null, of: seen?.of ?? null },
    isOpen: live?.state === "open",
    place,
  };
}

// ---- the comparison ----------------------------------------------------------------------------

/** The agents of the work a request is about, in the Run it stands in now. */
export interface Work {
  /** The Run of the request, and the one its result went on in. */
  runs: readonly string[];
  agents: readonly CodeRunAgent[];
}

const NOBODY: readonly CodeRunAgent[] = [];

export interface Compared {
  /** Null until the host answered: it runs the examples first, and that can take a while. */
  of: Comparison | null;
  /** Why there is none. */
  problem: string | null;
  work: Work;
}

/** The project of a request as its own host knows it: `AppRequest.project` is the one here. */
const projectOf = ({ request, place }: Pick<Asked, "request" | "place">): string =>
  place ? keyOf(place, place.project) : request.project;

/** What could not be read while the computer of the work was away is asked for again when it is back. */
function useBack(
  place: Place | null,
  loaded: readonly { problem: unknown; again: () => void }[],
): void {
  const isOff = isAway(place);
  const wasOff = useRef(isOff);
  useEffect(() => {
    const isBack = wasOff.current && !isOff;
    wasOff.current = isOff;
    if (isBack) for (const { problem, again } of loaded) if (problem !== null) again();
  }, [isOff]);
}

export function useCompared(asked: Asked): Compared {
  const { request, detail, isOpen, of: kept, place } = asked;
  const { id } = request;
  const { run: first, path } = detail;
  const here = useData(({ runs }) => runs);
  const there = useFar(({ computers }) => (place ? (computers[place.computer]?.runs ?? 0) : 0));
  const about = { workspace: projectOf(asked) };
  const heard = place ? there : here;
  const listed = useLoaded("coderun.list", about, { changed: heard });
  const runs = listed.data?.runs;
  const known = newestOf(runs ?? [], first);
  const run = known?.id ?? first;
  const now = [known?.seq, known?.lastEvent, known?.updatedAt, JSON.stringify(request)].join(" ");
  const loaded = useLoaded("app.compare", kept ? null : { run, path }, { changed: now });
  const of = kept ?? loaded.data;
  useBack(place, [listed, loaded]);

  const isOver = !isOpen && of?.files.findLast((file) => file.path === path)?.taken != null;
  useEffect(() => {
    if (isOver && !kept) see(id, { of });
  }, [isOver, kept, id, of]);

  const agents = known?.agents ?? NOBODY;
  return {
    of,
    problem: of === null && loaded.problem !== null ? whyNot(loaded.problem) : null,
    work: useMemo(() => ({ runs: [first, run], agents }), [first, run, agents]),
  };
}

/** The whole text of each version against that of the project, asked for while `on`. */
export function useWhole(
  about: Asked,
  { work }: Compared,
  on: boolean,
): { lines: (agent: string) => readonly CodeLine[] | null; isAsking: boolean } {
  const { path } = about.detail;
  const run = work.runs.at(-1)!;
  const asked = on ? { workspace: projectOf(about), scope: { run }, path } : null;
  const loaded = useLoaded("changes.file", asked);
  const { data, state } = loaded;
  useBack(about.place, [loaded]);
  const texts = useMemo(() => {
    const all = new Map<string, readonly CodeLine[]>();
    for (const { agent, headText } of data?.run?.parts ?? [])
      if (typeof headText === "string")
        all.set(agent, compareTexts(data?.baseText ?? "", headText));
    return all;
  }, [data]);
  return { lines: (agent) => texts.get(agent) ?? null, isAsking: on && state === "loading" };
}

// ---- the answer --------------------------------------------------------------------------------

type Choice = Omit<Params<"coderun.resolve">, "run" | "path" | "command">;

/** The name of the button for own words, beside the letters of the versions. */
export const OWN = "both";

export interface Two {
  rows: readonly ExampleRow[];
  sides: readonly Side[];
  taken: Taken | null;
  /** It waits for the person, here and now: only then is anything yellow. */
  isAsking: boolean;
  /** The other files of the work that wait, and the request of the next one. */
  others: { count: number; next: string | null };
  /** For the button of a version by its letter, and for the one of the own words. */
  of: (button: string) => {
    off: boolean;
    "aria-busy"?: true;
    "aria-disabled"?: true;
  };
  /** Why the host did not take the last answer, and which button had sent it. */
  refused: { by: string; why: string } | null;
  take: (agent: string) => void;
  /** An agent puts both together, with the person's words when there are any. */
  combine: (words: string) => void;
}

/** Inside a `CardPlace`, which says whether the view stands still. `at`: an earlier moment. */
export function useTwo(asked: Asked, compared: Compared, at: number | null = null): Two {
  const { request, detail, mine, isOpen } = asked;
  const { of, work } = compared;
  const { id } = request;
  const { run, path } = detail;
  const reply = useReply(id);
  const { isStill } = usePlace();
  const isReady = useHostReady();
  const requests = useData((data) => data.requests);
  const [pressed, setPressed] = useState<string | null>(null);

  const files = of?.files ?? [];
  const chosen = takenOf(files, { path, ended: request.ended, mine });
  const taken = takenAt(chosen, at);
  const isAsking = isOpen && isReady && !isAway(asked.place) && at === null && chosen === null;

  const send = (button: string, words: string, choice: Choice) => {
    if (!isAsking || reply.off) return;
    setPressed(button);
    reply.press(button, async () => {
      const done = await reply.send("coderun.resolve", { run, path, ...choice });
      if (done) see(id, { mine: { by: button, at: Date.now(), words } });
      return done;
    });
  };
  return {
    ...{ rows: rowsOf(of), sides: sidesOf(detail, of), taken, isAsking },
    others: othersOf(files, { id, path, runs: work.runs }, requests),
    of: (button) => {
      const { busy, off } = reply.of(button);
      return {
        // In the first moment a button does nothing and looks as it will: it would flicker.
        off: (off && isStill && !busy) || !isAsking,
        // It keeps the focus while its answer is on its way, and a second press counts for nothing.
        ...((busy || !isStill) && { "aria-disabled": true }),
        ...(busy && { "aria-busy": true }),
      };
    },
    refused:
      pressed !== null && reply.refused !== null ? { by: pressed, why: reply.refused } : null,
    take: (agent) => send(agent, "", { choice: { agent } }),
    combine: (words) => send(OWN, words, { choice: "agent-merge", ...(words !== "" && { words }) }),
  };
}

// ---- words -------------------------------------------------------------------------------------

/** The agents of a version by their short names: `Codex`, `Codex, Claude`. */
export const whoOf = ({ tools }: Pick<Side, "tools">): string =>
  tools.map((tool) => agentName(tool)).join(", ");

/** What the button of a version calls it (docs/desktop.md section 7.14). */
export const nameOf = (side: Side): string => side.answer ?? whoOf(side);

/** That a version was taken, by whom and when. */
export function chosenText({ by, at, isMe, words }: Taken): string {
  if (at === null) return t(by === OWN ? "start.compare.combined" : "two.chosen.plain");
  const time = clockTime(at);
  if (by === OWN) return t(words === "" ? "two.combined" : "two.wrote", { time });
  return t(isMe ? "two.chosen" : "two.chosen.other", { time });
}

/**
 * For the words that say what was chosen: they are read out when they come. Their button is gone or off
 * then, so the focus goes to them, unless the person is at something else in the view.
 */
export function useMarked<E extends HTMLElement>(
  taken: Taken | null,
  mine: Mine | null,
): RefObject<E | null> {
  const mark = useRef<E>(null);
  const isTaken = taken !== null;
  const was = useRef(isTaken);
  const now = useRef({ taken, mine });
  useEffect(() => {
    now.current = { taken, mine };
  });
  useEffect(() => {
    const isNews = isTaken && !was.current;
    was.current = isTaken;
    const { taken, mine } = now.current;
    if (!isNews || !taken) return;
    announce(chosenText(taken));
    const at = document.activeElement;
    const isLost = at === null || at === document.body || at.matches(":disabled");
    if (mine || isLost) mark.current?.focus();
  }, [isTaken]);
  return mark;
}
