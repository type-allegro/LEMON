// The clips of the timeline (docs/canvas-timeline.md section 6): what each conversation did on a step
// without a pause, when it waited for the person, and what is expected right of now. What a stretch of
// events makes is laid by the tracks of the workbench (ui/pro/timeline/calc).
import type { AppEvent, CallId } from "../../shared/app.ts";
import type { Tool } from "../../shared/journal.ts";
import { AGENTS } from "../base/product.ts";
import { agentsOf } from "../lite/model.ts";
import {
  clipKindOf,
  endOf,
  endsOf,
  isCheck,
  onceOf,
  taskOf,
  trackKeyOf,
  type ClipKind,
} from "../pro/timeline/calc/index.ts";
import { clipsOf as partsOf } from "../pro/timeline/calc/clips.ts";
import { NEIGHBOUR_MS } from "../pro/timeline/calc/events.ts";
import { share } from "../state/share.ts";
import { eventsAt, type Told } from "./then.ts";
import type { Expectation, Scene, SceneCall, SceneRequest } from "./types.ts";

/** What was done in a part of a clip. */
export interface Part {
  kind: Exclude<ClipKind, "wait">;
  from: number;
  /** Null while it goes on. */
  to: number | null;
  /** How a check or a merge ended (`AppEvent.ok`). */
  ok: boolean | null;
  /** Each edit that says how many lines it added and removed, and the sum of them. */
  edits: readonly { at: number; lines: number }[];
  lines: number;
}

/** What one conversation did on one step without a pause, or a time in which it waited. */
export interface SceneClip {
  /** Its kind and its first event, or the request when its event is not read yet. */
  id: string;
  kind: "work" | "wait";
  call: CallId;
  /** `AppEvent.step` while the plan has it, and its feature. Null for work on no step of the plan. */
  step: string | null;
  feature: string | null;
  /** Without a step: the event of the instruction it belongs to (`AppEvent.prompt`). */
  prompt: number | null;
  from: number;
  /** Null while it goes on: it is drawn to now. */
  to: number | null;
  /** Empty for a wait. */
  parts: readonly Part[];
  /** How many lines its edits added and removed. */
  lines: { added: number; removed: number };
  /** Of a wait that is open, or was when its computer went away: the oldest request, and its number. */
  request: string | null;
  number: number | null;
}

/** What is left of a step that is not done, right of now. Always an estimate (section 4). */
export interface ExpectedClip {
  /** The step. */
  id: string;
  feature: string;
  /** Null when no conversation is there to do it. */
  call: CallId | null;
  why: Expectation;
  from: number;
  to: number;
  /** The oldest request without whose answer it does not begin. */
  request: string | null;
  isNew: boolean;
}

/** The events on the three rows below. */
export interface SceneMarks {
  /** Files were written, by an agent or by the person. */
  saved: readonly AppEvent[];
  /** A check ran. One that was not let through did not. */
  checked: readonly AppEvent[];
  decided: readonly AppEvent[];
}

export interface Clips {
  /** In the order in which they began. Those of one conversation never overlap. */
  done: readonly SceneClip[];
  /** In the order of the plan. */
  expected: readonly ExpectedClip[];
  marks: SceneMarks;
}

/** A conversation, or the steps that no conversation is there for. */
export interface SceneRow {
  /** The conversation, empty for none. */
  id: string;
  call: CallId | null;
  agent: Tool | null;
  done: readonly SceneClip[];
  expected: readonly ExpectedClip[];
}

export interface RowGroup {
  /** The feature, the agent or the file; empty for work on no step of the plan. */
  id: string;
  rows: readonly SceneRow[];
}

/** A time in which a conversation waited. */
interface Asked {
  id: string;
  step: string | null;
  from: number;
  /** `Infinity` while it is open. */
  to: number;
  request: SceneRequest | null;
}

/** The clips of a scene, of now or of an earlier moment. `told.events` are all events. */
export function clipsOf(told: Told, scene: Scene, known?: Map<CallId, Laid>): Clips {
  const events = scene.past ? eventsAt(told, scene.at) : told.events;
  return {
    done: doneOf(told, events, scene, known),
    expected: expectedOf(scene),
    marks: marksOf(events),
  };
}

/**
 * Until when what goes on in a conversation of a paired computer is known, once that computer is away:
 * until it was read last (section 15.2). At a moment before that it went on.
 */
function awaysOf({ places }: Told, at: number): ReadonlyMap<CallId, number> {
  const all = new Map<CallId, number>();
  for (const [call, { away }] of Object.entries(places ?? {}))
    if (away !== null && away <= at) all.set(call, away);
  return all;
}

/** When a conversation ended, or when it was heard of last. */
const endsWith = ({ calls }: Told, aways: ReadonlyMap<CallId, number>) => {
  const ends = endsOf(calls);
  return aways.size === 0 ? ends : new Map([...aways, ...ends]);
};

/** The clips of one conversation with what they were laid from. */
export interface Laid {
  events: readonly AppEvent[];
  /** The rest of it, as a text. */
  from: string;
  clips: readonly SceneClip[];
}

/**
 * The clips of all conversations. `known` holds those of the last time: a conversation in which nothing
 * is new keeps its clips, so that one more event does not lay a long project again (docs/desktop.md
 * section 17).
 */
function doneOf(
  told: Told,
  events: readonly AppEvent[],
  scene: Scene,
  known: Map<CallId, Laid> = new Map(),
): SceneClip[] {
  const aways = awaysOf(told, scene.at);
  const ends = endsWith(told, aways);
  const steps: ReadonlySet<string> = new Set(scene.steps.map(({ id }) => id));
  const looks = scene.steps.map(({ id, feature, look }) => [id, feature, look]);
  const asked = askedOf(events, ends, scene, aways);
  const done = scene.calls.flatMap((call) => {
    const own = byCall(events).get(call.id) ?? [];
    const waits = asked.get(call.id) ?? [];
    const waited = waits.map((wait) => [...Object.values(wait), wait.to === Infinity]);
    const from = JSON.stringify([call.state, ends.get(call.id), looks, waited]);
    const last = known.get(call.id);
    if (
      last?.from === from &&
      last.events.length === own.length &&
      own.every((event, i) => event === last.events[i])
    )
      return last.clips;
    const stretches = stretchesOf(piecesOf(own, waits, ends), ends, steps);
    const away = aways.get(call.id) ?? null;
    const clips = share(last?.clips, laid(call, stretches, waits, ends, scene, away));
    known.set(call.id, { events: own, from, clips });
    return clips;
  });
  return done.sort((a, b) => a.from - b.from);
}

/** The events of each conversation that make a clip or end a pause, in the order of time. */
const byCall = onceOf((events: readonly AppEvent[]) => {
  const all = new Map<CallId, AppEvent[]>();
  for (const event of events) {
    if (event.call === null || (event.kind !== "prompt" && clipKindOf(event) === null)) continue;
    const own = all.get(event.call);
    if (own) own.push(event);
    else all.set(event.call, [event]);
  }
  return all;
});

// ---- waiting ---------------------------------------------------------------------------------

/**
 * When each conversation waited; what overlaps is one. The state of the project tells of a request
 * before its event is read. One that names no conversation, as that of work in copies, is of the
 * conversation that worked on its step first: the host names that agent first too.
 */
function askedOf(
  events: readonly AppEvent[],
  ends: ReturnType<typeof endsOf>,
  { steps, requests }: Scene,
  aways: ReadonlyMap<CallId, number>,
): Map<CallId, Asked[]> {
  const callOf = (call: CallId | null, step: string | null): CallId | null =>
    call ?? steps.find(({ id }) => id === step)?.calls[0] ?? null;
  const all = [
    ...events.flatMap((event) =>
      event.kind === "wait"
        ? [
            {
              ...{ id: `wait:${event.id}`, call: callOf(event.call, event.step), step: event.step },
              ...{ from: event.at, to: endOf(event, ends), request: null },
            },
          ]
        : [],
    ),
    ...requests.flatMap((request) => {
      if (!request.holds) return [];
      const { id, step, at: from } = request;
      const call = callOf(request.call, step);
      const to = Math.max(from, aways.get(call ?? "") ?? Infinity);
      return [{ id: `wait:${id}`, call, step, from, to, request }];
    }),
  ].sort((a, b) => a.from - b.from);
  const asked = new Map<CallId, Asked[]>();
  for (const { call, ...wait } of all) {
    if (call === null) continue;
    const own = asked.get(call) ?? [];
    asked.set(call, own);
    const last = own.at(-1);
    if (last && wait.from < last.to) {
      last.to = Math.max(last.to, wait.to);
      last.request ??= wait.request;
      last.step ??= wait.step;
    } else own.push(wait);
  }
  return asked;
}

// ---- work ------------------------------------------------------------------------------------

/** An event, or what of it lies between two waits. `waits`: how many of them were before it. */
interface Piece {
  event: AppEvent;
  waits: number;
}

/**
 * The events without the times in which their conversation waited. What a sub-agent did meanwhile
 * stands on the rows below alone.
 */
function piecesOf(
  events: readonly AppEvent[],
  waits: readonly Asked[],
  ends: ReturnType<typeof endsOf>,
): Piece[] {
  const pieces: Piece[] = [];
  let past = 0;
  let isCut = false;
  for (const event of events) {
    if (event.kind === "wait") continue;
    while (past < waits.length && waits[past]!.to <= event.at) past++;
    const end = endOf(event, ends);
    if ((waits[past]?.from ?? Infinity) >= end) {
      pieces.push({ event, waits: past });
      continue;
    }
    isCut = true;
    let from = event.at;
    for (let i = past; from < end; i++) {
      const wait = waits[i];
      const to = Math.min(end, wait?.from ?? Infinity);
      const isFirst = from === event.at;
      if (to > from || (isFirst && to === from))
        pieces.push({
          waits: i,
          event: {
            ...event,
            ...{
              at: from,
              until: to === Infinity ? null : to,
              lines: isFirst ? event.lines : null,
            },
          },
        });
      if (!wait) break;
      from = Math.max(from, wait.to);
    }
  }
  return isCut ? pieces.sort((a, b) => a.event.at - b.event.at) : pieces;
}

/** A stretch of work. */
interface Stretch {
  key: string;
  waits: number;
  events: AppEvent[];
  from: number;
  /** The last thing that is known of it, and whether something in it goes on. */
  to: number;
  isOpen: boolean;
}

/**
 * The stretches of work of one conversation. Another step, a wait and the end of a turn part them: a
 * turn is over when nothing was done for a while and an instruction comes.
 */
function stretchesOf(
  pieces: readonly Piece[],
  ends: ReturnType<typeof endsOf>,
  steps: ReadonlySet<string>,
): Stretch[] {
  const all: Stretch[] = [];
  let last: Stretch | null = null;
  let isOver = false;
  for (const { event, waits } of pieces) {
    if (event.kind === "prompt") {
      isOver ||= last !== null && event.at - last.to > NEIGHBOUR_MS;
      continue;
    }
    const key = trackKeyOf(event, steps) ?? `call:${event.call}`;
    if (last === null || last.key !== key || last.waits !== waits || isOver) {
      last = { key, waits, events: [], from: event.at, to: event.at, isOpen: false };
      all.push(last);
      isOver = false;
    }
    const end = endOf(event, ends);
    last.events.push(event);
    last.to = Math.max(last.to, end === Infinity ? event.at : end);
    last.isOpen ||= end === Infinity;
  }
  return all;
}

const isEdit = ({ kind, ok, denied }: AppEvent): boolean =>
  kind === "edit" && ok !== false && !denied;

const linesOf = (events: readonly AppEvent[]): SceneClip["lines"] =>
  events.filter(isEdit).reduce(
    (sum, { lines }) => ({
      added: sum.added + (lines?.added ?? 0),
      removed: sum.removed + (lines?.removed ?? 0),
    }),
    { added: 0, removed: 0 },
  );

/** What was done in a clip that ends at `end`. */
function partsIn(
  events: readonly AppEvent[],
  ends: ReturnType<typeof endsOf>,
  end: number | null,
): Part[] {
  const edits = events.flatMap((event) =>
    isEdit(event) && event.lines
      ? [{ at: event.at, lines: event.lines.added + event.lines.removed }]
      : [],
  );
  return partsOf(events, ends).clips.flatMap(({ kind, from, to, ok }): Part[] => {
    if (kind === "wait" || (end !== null && from > end)) return [];
    const own = kind === "edit" ? edits.filter(({ at }) => at >= from && at <= to) : [];
    const till = Math.min(to, end ?? Infinity);
    return [
      {
        ...{ kind, from, to: till === Infinity ? null : till, ok, edits: own },
        lines: own.reduce((sum, { lines }) => sum + lines, 0),
      },
    ];
  });
}

/** The clips of one conversation: its work and its waits. */
function laid(
  { id: call, state }: SceneCall,
  stretches: readonly Stretch[],
  waits: readonly Asked[],
  ends: ReturnType<typeof endsOf>,
  { steps }: Scene,
  /** When its computer was read last, while that is away. */
  away: number | null,
): SceneClip[] {
  const looks = new Map(steps.map((step) => [step.id, step]));
  const work = stretches.map((stretch, i): SceneClip => {
    const { key, events, from, isOpen } = stretch;
    const task = taskOf(key);
    const step = task.kind === "step" ? looks.get(task.id)! : null;
    // The last stretch goes on while its conversation has a turn. With its step it ends too.
    const isLast = i === stretches.length - 1 && stretch.waits === waits.length;
    const isOn = step === null || (step.look !== "done" && step.look !== "dropped");
    const next = stretches[i + 1]?.from ?? Infinity;
    const goesOn = isLast && state === "working" && (isOpen || isOn);
    const to = !goesOn ? Math.min(stretch.to, next) : away && Math.max(stretch.to, away);
    return {
      ...{ id: `work:${events[0]!.id}:${stretch.waits}`, kind: "work", call, from, to },
      ...{ step: step?.id ?? null, feature: step?.feature ?? null },
      prompt: task.kind === "prompt" ? Number(task.id) : null,
      ...{ parts: partsIn(events, ends, to), lines: linesOf(events), request: null, number: null },
    };
  });
  return [
    ...work,
    ...waits.map(({ id, step, from, to, request }): SceneClip => {
      const own = step === null ? undefined : looks.get(step);
      return {
        ...{ id, kind: "wait", call, from, to: to === Infinity ? null : to },
        ...{ step: own?.id ?? null, feature: own?.feature ?? null, prompt: null },
        ...{ parts: [], lines: { added: 0, removed: 0 } },
        // It is open, also when nobody knows how it went on.
        ...{ request: request?.id ?? null, number: request?.number ?? null },
      };
    }),
  ];
}

// ---- what is expected, and the rows below ----------------------------------------------------

function expectedOf({ at, end, steps, requests }: Scene): ExpectedClip[] {
  return steps.flatMap(({ id, feature, came }): ExpectedClip[] => {
    const step = end?.steps[id];
    if (!step || step.begin === null || step.end === null) return [];
    const from = Math.max(step.begin, at);
    if (step.end <= from) return [];
    const request = requests.find(
      (one) => one.holds && (one.step === id || one.blocks.includes(id)),
    );
    return [
      {
        ...{ id, feature, call: step.call, why: step.why, from, to: step.end },
        ...{ request: request?.id ?? null, isNew: came?.isNew ?? false },
      },
    ];
  });
}

export const marksOf = onceOf((events: readonly AppEvent[]): SceneMarks => ({
  saved: events.filter(isEdit),
  checked: events.filter(isCheck),
  decided: events.filter(({ kind }) => kind === "decision"),
}));

// ---- the rows --------------------------------------------------------------------------------

const agentOf = (call: CallId | null): Tool | null =>
  call === null ? null : (agentsOf([call])[0] ?? null);

/** The rows of some clips: one for each conversation, the one that began first on top. */
function rowsOf(done: readonly SceneClip[], expected: readonly ExpectedClip[]): SceneRow[] {
  const calls = [
    ...new Set([...done.map(({ call }) => call), ...expected.map(({ call }) => call)]),
  ];
  return calls.map((call) => ({
    ...{ id: call ?? "", call, agent: agentOf(call) },
    done: done.filter((clip) => clip.call === call),
    expected: expected.filter((clip) => clip.call === call).sort((a, b) => a.from - b.from),
  }));
}

/**
 * The rows by feature, in the order of the plan: each feature has its group, also with nothing in it.
 * Work on no step of the plan stands last.
 */
export function rowsByFeature({ done, expected }: Clips, { features }: Scene): RowGroup[] {
  const group = (id: string | null): RowGroup => ({
    id: id ?? "",
    rows: rowsOf(
      done.filter((clip) => clip.feature === id),
      expected.filter((clip) => clip.feature === id),
    ),
  });
  const none = group(null);
  return [...features.map(({ id }) => group(id)), ...(none.rows.length > 0 ? [none] : [])];
}

/** The rows by agent. The steps that no conversation is there for stand last. */
export function rowsByAgent({ done, expected }: Clips): RowGroup[] {
  const rows = rowsOf(done, expected);
  return [...Object.keys(AGENTS), null].flatMap((agent) => {
    const own = rows.filter((row) => row.agent === agent);
    return own.length > 0 ? [{ id: agent ?? "", rows: own }] : [];
  });
}

/**
 * The rows by file, the one that was edited first on top. A clip here is a stretch of edits of one
 * file. An edit of several files does not say how many lines of each it changed, so it has none here.
 */
export function rowsByFile(told: Told, scene: Scene): RowGroup[] {
  const ends = endsWith(told, awaysOf(told, scene.at));
  const features = new Map(scene.steps.map(({ id, feature }) => [id, feature]));
  const files = new Map<string, Map<CallId, AppEvent[]>>();
  for (const event of scene.past ? eventsAt(told, scene.at) : told.events) {
    if (event.call === null || !isEdit(event)) continue;
    const edit = event.files.length > 1 ? { ...event, lines: null } : event;
    for (const path of new Set(event.files)) {
      const calls = files.get(path) ?? new Map<CallId, AppEvent[]>();
      files.set(path, calls);
      const own = calls.get(event.call);
      if (own) own.push(edit);
      else calls.set(event.call, [edit]);
    }
  }
  return [...files].map(([path, calls]) => ({
    id: path,
    rows: [...calls].map(([call, edits]): SceneRow => ({
      ...{ id: call, call, agent: agentOf(call), expected: [] },
      done: partsOf(edits, ends).clips.map(({ from, to }): SceneClip => {
        const own = edits.filter(({ at }) => at >= from && at <= to);
        const step = own[0]!.step;
        const feature = step === null ? null : (features.get(step) ?? null);
        const till = to === Infinity ? null : to;
        return {
          ...{ id: `file:${own[0]!.id}`, kind: "work", call, from, to: till, feature },
          ...{ step: feature === null ? null : step, prompt: own[0]!.prompt },
          ...{ parts: partsIn(own, ends, till), lines: linesOf(own), request: null, number: null },
        };
      }),
    })),
  }));
}
