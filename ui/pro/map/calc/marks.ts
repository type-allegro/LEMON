// Activity, Changes and Checks: what each file shows, and what a box, a card and a square make of it
// (docs/desktop.md sections 12.3 and 12.9). An earlier time is the same with the data of that time.
import type { AppEvent, AppRequest, AppState, Call, ChangedPath } from "../../../../shared/app.ts";
import type { FlowGraph } from "../../../../shared/flow.ts";
import type { Tool } from "../../../../shared/journal.ts";
import { clipsOf } from "../../timeline/calc/clips.ts";
import { clipKindOf, endsOf } from "../../timeline/calc/events.ts";
import type { Past } from "../../timeline/calc/index.ts";
import type { Reach } from "./reach.ts";
import type { CheckMark, FileMark, Marks, Sum, Work } from "./types.ts";

export type Layer = "activity" | "changes" | "reach" | "checks";

const TOOLS: readonly string[] = ["claude-code", "codex", "cursor"] satisfies Tool[];
const isTool = (actor: string): actor is Tool => TOOLS.includes(actor);

/** Whether it waits for the person: only that is yellow (section 15.2). */
export const waits = (work: Pick<Work, "kind"> | null | undefined): boolean =>
  work?.kind === "wait" || work?.kind === "apply";

/** What the open requests would change if they were allowed. */
export function nextFiles(state: Pick<AppState, "requests">): Set<string> {
  const out = new Set<string>();
  for (const request of state.requests ?? []) {
    const { state: stands, detail } = request;
    if (stands !== "open" || (detail.kind !== "tool" && detail.kind !== "apply")) continue;
    for (const file of detail.files) out.add(file.path);
  }
  return out;
}

/** One agent at one file. */
interface Part extends Omit<Work, "who" | "copies"> {
  who: Tool;
  /** The place of its conversation in the order of the calls, and whether it has a copy of its own. */
  order: number;
  copy: boolean;
}

/** The files with everybody who is at them. */
class Places {
  readonly #at = new Map<string, Part[]>();
  readonly #calls: ReadonlyMap<string, { call: Call; order: number }>;

  constructor(calls: readonly Call[]) {
    const sorted = [...calls].sort((a, b) => a.called - b.called || 0);
    this.#calls = new Map(sorted.map((call, order) => [call.id, { call, order }]));
  }

  /** `call`: the conversation it does it in. */
  add(path: string, who: Tool, call: string | null, work: Omit<Work, "who" | "copies">): void {
    const known = call === null ? undefined : this.#calls.get(call);
    const part = { ...work, who, order: known?.order ?? Infinity, copy: Boolean(known?.call.run) };
    const parts = this.#at.get(path);
    if (parts) parts.push(part);
    else this.#at.set(path, [part]);
  }

  /** All of `agents` wait at one file, in the order in which the conversations of `run` called. */
  wait(path: string, agents: readonly Tool[], run: string, work: Omit<Work, "who">): void {
    const calls = [...this.#calls.values()];
    for (const who of new Set(agents)) {
      const of = calls.find(({ call }) => call.run === run && call.agent === who);
      this.add(path, who, of?.call.id ?? null, work);
    }
  }

  works(): Map<string, Work> {
    const out = new Map<string, Work>();
    for (const [path, parts] of this.#at) {
      parts.sort((a, b) => (a.order === b.order ? 0 : a.order - b.order));
      // Two at one file: what waits is said before what goes on, and of two alike the older.
      const rank = (part: Part) => (waits(part) ? 0 : part.until === null ? 1 : 2);
      const { kind, since, until } = parts.reduce((best, part) =>
        (rank(part) - rank(best) || part.since - best.since) < 0 ? part : best,
      );
      const who = [...new Set(parts.map((part) => part.who))];
      const copies = who.length > 1 && !waits({ kind }) && parts.every((part) => part.copy);
      out.set(path, { kind, who, since, until, ...(copies && { copies }) });
    }
    return out;
  }
}

/** A request about work in copies: it says itself at which file it waits (section 12.3). */
function copiesAsk(places: Places, { detail, agent, agents = [agent], at }: AppRequest): void {
  if (detail.kind === "conflict")
    places.wait(detail.path, agents, detail.run, { kind: "wait", since: at, until: null });
  if (detail.kind === "apply" && detail.files[0])
    places.wait(detail.files[0].path, agents, detail.run, {
      kind: "apply",
      since: at,
      until: null,
    });
}

/**
 * Who works on which file, from the calls and requests of `AppState` and the events of `app.events`
 * up to its time. What a conversation does and since when is the clip of its newest event, where is
 * the newest event that names files; while a request of it is open, the first of these waits. A
 * question it does not wait for (section 7.4) changes nothing. A conversation that ended or rests is
 * nowhere.
 */
export function activityOf(
  state: Pick<AppState, "calls" | "requests">,
  events: readonly AppEvent[],
): Map<string, Work> {
  const calls = state.calls ?? [];
  const places = new Places(calls);
  const asked = new Map<string, number>();
  const atMerge = new Set<string>();
  for (const request of state.requests ?? []) {
    if (request.state !== "open" || request.goesOn) continue;
    const { detail } = request;
    if (detail.kind === "conflict" || detail.kind === "apply") {
      atMerge.add(detail.run);
      copiesAsk(places, request);
    } else if (request.call !== null)
      asked.set(request.call, Math.min(request.at, asked.get(request.call) ?? Infinity));
  }
  const own = new Map<string, AppEvent[]>();
  for (const { id, state: does, run } of calls)
    if ((does === "working" || does === "waiting") && !(run && atMerge.has(run))) own.set(id, []);
  if (own.size > 0)
    for (const event of events)
      if (event.call !== null && isTool(event.actor) && clipKindOf(event))
        own.get(event.call)?.push(event);

  const ends = endsOf(calls);
  for (const [id, list] of own) {
    const where = list.findLast(({ files }) => files.length > 0);
    if (!where) continue;
    const who = where.actor as Tool;
    const since = asked.get(id);
    if (since !== undefined) {
      places.add(where.files[0]!, who, id, { kind: "wait", since, until: null });
      continue;
    }
    // A wait that was answered is over, also when nothing came after it yet. A command that nobody
    // ended goes on below what was done since.
    const newest = list.findLast(({ kind }) => kind !== "wait");
    const clip = clipsOf(list, ends).clips.findLast(
      ({ kind, from }) => kind !== "wait" && newest !== undefined && from <= newest.at,
    );
    if (!clip) continue;
    for (const path of new Set(where.files))
      places.add(path, who, id, { kind: clip.kind, since: clip.from, until: null });
  }
  return places.works();
}

/** Who worked on which file at an earlier time (section 12.9). */
export function activityThen(
  { files, waiting }: Pick<Past, "files" | "waiting">,
  { calls, events }: { calls: readonly Call[]; events: readonly AppEvent[] },
): Map<string, Work> {
  const places = new Places(calls);
  /** The conversations that stand elsewhere, and the files of the others. */
  const placed = new Set<string>();
  for (const wait of waiting) {
    const work = { kind: "wait", since: wait.at, until: null } as const;
    if (wait.call !== null) {
      const at = files.find(({ call }) => call === wait.call);
      if (!at || !isTool(at.who) || placed.has(wait.call)) continue;
      places.add(at.path, at.who, wait.call, work);
      placed.add(wait.call);
      continue;
    }
    // LEMON's own question about the copies of a Run: all who worked at that task wait there.
    const task = events.filter((event) => sameTask(event, wait) && event.at <= wait.at);
    const path = task.findLast((event) => event.files.length > 0)?.files[0];
    if (path === undefined) continue;
    for (const { call, actor } of task) {
      if (call === null || !isTool(actor) || placed.has(call)) continue;
      places.add(path, actor, call, work);
      placed.add(call);
    }
  }
  for (const { path, who, call, kind, since, at, going } of files)
    if (isTool(who) && !(call !== null && placed.has(call)))
      places.add(path, who, call, { kind, since, until: going ? null : at });
  return places.works();
}

const sameTask = (a: AppEvent, b: AppEvent): boolean =>
  b.step !== null ? a.step === b.step : b.prompt !== null && a.prompt === b.prompt;

export interface MarksInput {
  /** The switches that are on. */
  layers: ReadonlySet<Layer>;
  activity?: ReadonlyMap<string, Work>;
  next?: ReadonlySet<string>;
  changes?: readonly ChangedPath[];
  graph?: Pick<FlowGraph, "checks">;
  reach?: Reach | null;
  /** Files that are here now and were not at the time shown, with when they came (section 12.9). */
  later?: ReadonlyMap<string, number>;
}

/** What every file shows that shows something. */
export function marksOf(input: MarksInput): Map<string, FileMark> {
  const out = new Map<string, FileMark>();
  const of = (path: string): FileMark => {
    let mark = out.get(path);
    if (!mark) {
      mark = { work: null, next: false, change: null, check: null, reach: null, later: null };
      out.set(path, mark);
    }
    return mark;
  };
  if (input.layers.has("activity")) {
    for (const [path, work] of input.activity ?? []) of(path).work = work;
    for (const path of input.next ?? []) of(path).next = true;
  }
  if (input.layers.has("changes"))
    for (const { path, status, added, removed } of input.changes ?? [])
      of(path).change = { status, added, removed };
  if (input.layers.has("checks")) {
    for (const { node, state, at } of input.graph?.checks?.nodes ?? [])
      if (node.startsWith("f:")) of(node.slice(2)).check = { state, at };
  }
  if (input.layers.has("reach") && input.reach) {
    const { start, direct, indirect } = input.reach;
    of(start).reach = { how: "start", names: [] };
    for (const [path, names] of direct) of(path).reach = { how: "direct", names };
    for (const path of indirect) of(path).reach = { how: "indirect", names: [] };
  }
  for (const [path, at] of input.later ?? []) of(path).later = at;
  return out;
}

/** With a reach shown, whether a file is not touched by it. */
export const isReachShown = (marks: Marks): boolean => {
  for (const mark of marks.values()) if (mark.reach) return true;
  return false;
};

/** A file is listed in a box that does not show all when one of these is so (section 12.3). */
export const matters = (mark: FileMark | undefined): boolean =>
  mark !== undefined &&
  (mark.work !== null ||
    mark.next ||
    mark.change !== null ||
    mark.check?.state === "failed" ||
    (mark.reach !== null && mark.reach.how !== "none"));

/** Which files a box lists first when it has no room for all that matter: the smallest number. */
export function weight(mark: FileMark | undefined, selected: boolean): number {
  if (waits(mark?.work)) return 0;
  if (selected || mark?.reach?.how === "start") return 1;
  if (mark?.work) return 2;
  if (mark?.next) return 3;
  if (mark?.check?.state === "failed") return 4;
  if (mark?.reach?.how === "direct") return 5;
  if (mark?.change) return 6;
  return mark?.reach?.how === "indirect" ? 7 : 8;
}

export function sumOf(paths: readonly string[], marks: Marks): Sum {
  const sum: Sum = {
    files: paths.length,
    changed: 0,
    added: 0,
    removed: 0,
    working: 0,
    waiting: 0,
    next: 0,
    passed: 0,
    failed: 0,
    stale: 0,
  };
  if (marks.size === 0) return sum;
  for (const path of paths) {
    const mark = marks.get(path);
    if (!mark) continue;
    if (mark.change) {
      sum.changed++;
      sum.added += mark.change.added;
      sum.removed += mark.change.removed;
    }
    if (mark.work) sum[waits(mark.work) ? "waiting" : "working"]++;
    if (mark.next) sum.next++;
    if (mark.check) sum[mark.check.state]++;
  }
  return sum;
}

/** The colour of a row, card or square: each agent has one, two agents have none of their own. */
export type Tint =
  | "wait"
  | Tool
  | "both"
  | "next"
  | "start"
  | "direct"
  | "indirect"
  | CheckMark["state"]
  | "changed";

/**
 * The one colour of a square, and of the row or card around a file: what waits before who works,
 * then what the open request would change, the reach, the checks, and that it changed. Null for a
 * plain one.
 */
export function tintOf(mark: FileMark | null | undefined): Tint | null {
  if (!mark) return null;
  if (waits(mark.work)) return "wait";
  if (mark.work) return mark.work.who.length > 1 ? "both" : mark.work.who[0]!;
  if (mark.next) return "next";
  if (mark.reach && mark.reach.how !== "none") return mark.reach.how;
  if (mark.check) return mark.check.state;
  return mark.change ? "changed" : null;
}

/** What the heading of a box and a card say of the checks: the worst first, null without any. */
export function checkOf(sum: Sum): CheckMark["state"] | null {
  if (sum.failed > 0) return "failed";
  if (sum.stale > 0) return "stale";
  return sum.passed > 0 ? "passed" : null;
}
