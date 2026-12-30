// What stands in the rows of the time board (docs/canvas-timeline.md section 6, SPEC.md 8.2): the clips
// of ui/scene with their names, and what they leave open: how the rest of a step stands apart from now,
// where a conversation ended, and a step that was dropped. Pure.
import type { AppEvent, CallId } from "../../../shared/app.ts";
import type { Tool } from "../../../shared/journal.ts";
import { onceOf } from "../../pro/timeline/calc/index.ts";
import type { ExpectedClip, Part, RowGroup, SceneClip, SceneRow } from "../../scene/clips.ts";
import type { Scene } from "../../scene/types.ts";
import type { Place } from "../../state/far.ts";
import { MINUTE } from "./seen.ts";

/**
 * `work`: it was done. `asks`: it waits for the person now, the only yellow one, and `asked`: it did.
 * `away`: its conversation had ended and was taken up again. `end`: it ended here. `ahead`: expected.
 * `dropped`: what is left of the time of a step that was taken out.
 */
export type Look = "work" | "asks" | "asked" | "away" | "end" | "ahead" | "dropped";

export interface Piece {
  id: string;
  look: Look;
  agent: Tool | null;
  /** The step, and its name or that of what was asked for. */
  step: string | null;
  name: string;
  /** The name stands in it: only the first clip of a step has it, and in the rows by file each one. */
  named: boolean;
  /** Of the rows by file. */
  file: string | null;
  from: number;
  /** Null while it goes on: it is drawn to now. */
  to: number | null;
  parts: readonly Part[];
  /** Work on a step that was dropped. */
  faint: boolean;
  /** The number of the request it waits for. */
  number: number | null;
  /** Expected, but not without the answer to a request. */
  held: boolean;
  isNew: boolean;
  /** The minutes a step to do is expected to take, null for the rest of one that goes on. */
  minutes: number | null;
  /** When an undo set back the step that is expected here. Every other piece has none. */
  undone?: number | null;
  /** Another expected clip of its group has the same name, so it says whose it is. */
  alike: boolean;
  /**
   * The paired computer its conversation is on (docs/canvas-timeline.md section 15.2). While that is
   * away it has no colour, and it cannot be pressed. Every other piece has none.
   */
  place?: Place;
}

export interface Lane {
  id: string;
  /** By their begin. None lies over another. */
  pieces: readonly Piece[];
}

export interface Group {
  /** The feature, the agent or the file. For work on no step of the plan: its conversation. */
  id: string;
  /** Set for work on no step, in the rows by feature. */
  call: CallId | null;
  lanes: readonly Lane[];
}

/** A time in which a conversation was over before it went on. */
export interface Away {
  call: CallId;
  from: number;
  to: number;
}

const ENDED = "event.session.end";

/** The times between the end of a conversation and the next thing that is heard of it. */
export const awaysOf = onceOf((events: readonly AppEvent[]): readonly Away[] => {
  const ended = new Map<CallId, number>();
  const all: Away[] = [];
  for (const { call, at, kind, text } of events) {
    if (call === null) continue;
    const from = ended.get(call);
    if (kind === "session" && text.code === ENDED) ended.set(call, from ?? at);
    else if (from !== undefined) {
      ended.delete(call);
      if (at > from) all.push({ call, from, to: at });
    }
  }
  return all;
});

/** What the names and the ends are taken from. */
export interface Known {
  scene: Pick<Scene, "at" | "steps" | "calls" | "changed">;
  /** The words of an instruction, null where they are not known. */
  asked: (prompt: number) => string | null;
  aways: readonly Away[];
  /** The rows are files. */
  byFile?: boolean;
}

/** The rest of a step stands so far from now at most, and a third of itself. */
const APART = MINUTE;
/** What is left of less than this is not drawn: of a step that goes on, and of one to do. */
const LEAST_REST = 0.4 * MINUTE;
const LEAST = 0.05 * MINUTE;
/** A step that began less than this ago has no room for its name but in what is expected of it. */
const YOUNG = 1.5 * MINUTE;
/** So near two clips touch. */
const TOUCHES = MINUTE / 60;

const PLAIN = {
  ...{ step: null, file: null, parts: [] as readonly Part[], faint: false, number: null },
  ...{ held: false, isNew: false, minutes: null, undone: null, alike: false, named: false },
};

/** The pieces of clips that did not change are the same objects, so that they are not drawn again. */
const drawn = new WeakMap<SceneClip, Piece>();

function pieceOf(
  clip: SceneClip,
  own: Pick<Piece, "agent" | "name" | "named" | "file" | "faint" | "place">,
) {
  const known = drawn.get(clip);
  if (
    known &&
    known.agent === own.agent &&
    known.name === own.name &&
    known.named === own.named &&
    known.file === own.file &&
    known.faint === own.faint &&
    known.place === own.place
  )
    return known;
  const { id, kind, step, from, to, parts, number } = clip;
  const piece: Piece = {
    ...PLAIN,
    ...own,
    ...{ id: own.file === null ? id : `${own.file}|${id}`, step, from, to, parts, number },
    // One that waited when its computer went away has the number of its request still.
    look: kind === "work" ? "work" : to === null || number !== null ? "asks" : "asked",
  };
  drawn.set(clip, piece);
  return piece;
}

/** What is expected of a step, apart from the line of now. Null when next to nothing is left. */
function aheadOf(
  { id, why, from, to, request, isNew }: ExpectedClip,
  {
    name,
    agent,
    undone,
    isYoung,
    now,
  }: Pick<Piece, "name" | "agent" | "undone"> & { isYoung: boolean; now: number },
): Piece | null {
  const left = to - from;
  const isOn = why === "doing" || why === "over";
  if (left <= (isOn ? LEAST_REST : LEAST)) return null;
  // One that waits or stands still goes on a minute from now as it is.
  const isApart = isOn || why === "todo";
  return {
    ...PLAIN,
    ...{ id: `ahead:${id}`, look: "ahead", agent, step: id, name, to, isNew, undone },
    from: isApart ? Math.max(from, now + Math.min(APART, left / 3)) : from,
    named: why === "todo" || (isOn && isYoung),
    held: request !== null,
    minutes: why === "todo" ? left : null,
  };
}

/**
 * A word to the plan takes no time. Between two others it is no clip of its own: what is called after
 * the step is the work that follows.
 */
function isWord({ kind, from, to, parts, lines }: SceneClip, row: readonly SceneClip[], i: number) {
  if (kind !== "work" || to === null || to - from >= TOUCHES) return false;
  if (lines.added + lines.removed > 0 || parts.some((part) => part.kind === "check")) return false;
  const [before, next] = [row[i - 1], row[i + 1]];
  return (
    (next !== undefined && next.from - to < TOUCHES) ||
    (before !== undefined && before.to !== null && from - before.to < TOUCHES)
  );
}

/** The groups of the board: `rows` are those of ui/scene by feature, by agent or by file. */
export function groupsOf(rows: readonly RowGroup[], known: Known): Group[] {
  const { scene, asked, aways, byFile = false } = known;
  const { at: now, calls, changed } = scene;
  const steps = new Map(scene.steps.map((step) => [step.id, step]));
  const titles = new Map(calls.map(({ id, title }) => [id, title]));
  const places = new Map(calls.flatMap(({ id, place }) => (place ? [[id, place] as const] : [])));
  /** Nothing for a conversation of this computer. */
  const placed = (call: CallId | null): Pick<Piece, "place"> => {
    const place = places.get(call ?? "");
    return place ? { place } : {};
  };
  const isYoung = (id: string | null): boolean => {
    const step = id === null ? undefined : steps.get(id);
    return step?.look === "doing" && step.started !== null && now - step.started < YOUNG;
  };

  const laneOf = (group: RowGroup, row: SceneRow): Piece[] => {
    const file = byFile ? group.id : null;
    const at = placed(row.call);
    const seen = new Set<string>();
    const clips = row.done.filter((clip, i) => byFile || !isWord(clip, row.done, i));
    const done = clips.map((clip) => {
      const { step, prompt, call } = clip;
      const own = step === null ? undefined : steps.get(step);
      const name = own?.name ?? (prompt === null ? null : asked(prompt)) ?? titles.get(call) ?? "";
      const task = `${step ?? ""}|${step === null ? prompt : ""}`;
      const isFirst = clip.kind === "work" && !seen.has(task);
      if (isFirst) seen.add(task);
      return pieceOf(clip, {
        ...{ agent: row.agent, name, file, faint: own?.look === "dropped" },
        named: byFile || (isFirst && !isYoung(step)),
        ...at,
      });
    });
    const ahead = row.expected.flatMap((clip) => {
      const { id } = clip;
      const { name = "", undone = null } = steps.get(id) ?? {};
      const piece = aheadOf(clip, { name, agent: row.agent, undone, isYoung: isYoung(id), now });
      return piece ? [{ ...piece, ...at }] : [];
    });
    return [...done, ...ahead];
  };

  const groups = rows.flatMap((group): { id: string; call: CallId | null; lanes: Lane[] }[] => {
    const lanes = group.rows.map((row) => ({ id: row.id, pieces: laneOf(group, row) }));
    // Work on no step is that of its conversation: each stands for itself, by its name.
    if (group.id === "" && group.rows.every(({ call, done }) => call !== null && done.length > 0))
      return lanes.map((lane) => ({ id: `call:${lane.id}`, call: lane.id, lanes: [lane] }));
    return [{ id: group.id, call: null, lanes }];
  });

  if (!byFile) {
    /** Puts a piece into the lane in which its conversation was last before it. */
    const put = (call: CallId, piece: Piece): void => {
      let last: { pieces: Piece[]; at: number } | null = null;
      for (const { lanes } of groups)
        for (const lane of lanes) {
          if (lane.id !== call) continue;
          const pieces = lane.pieces as Piece[];
          const before = pieces.findLast(
            ({ look, from }) => look !== "ahead" && from <= piece.from,
          );
          if (before && (!last || before.from > last.at)) last = { pieces, at: before.from };
        }
      if (!last) return;
      const next = last.pieces.findIndex(({ from }) => from > piece.from);
      last.pieces.splice(next < 0 ? last.pieces.length : next, 0, piece);
    };
    const agents = new Map(calls.map(({ id, agent }) => [id, agent]));
    const bare = (call: CallId) => ({
      ...PLAIN,
      ...{ agent: agents.get(call) ?? null, name: titles.get(call) ?? "" },
      ...placed(call),
    });
    for (const { call, from, to } of aways)
      put(call, { ...bare(call), id: `away:${call}:${from}`, look: "away", from, to });
    for (const { id, ended } of calls)
      if (ended)
        put(id, { ...bare(id), id: `end:${id}`, look: "end", from: ended.at, to: ended.at });

    // A step that was dropped leaves the time it would have taken, in a row of its own.
    for (const { id, name, was } of changed?.dropped ?? []) {
      const step = steps.get(id);
      if (!step || was === null || was.end === null || was.end <= now) continue;
      const agent = agents.get(was.call ?? "") ?? step.agents[0] ?? null;
      const group =
        groups.find((one) => one.id === step.feature) ?? groups.find((one) => one.id === agent);
      group?.lanes.push({
        id: `dropped:${id}`,
        pieces: [
          {
            ...PLAIN,
            ...{ id: `dropped:${id}`, look: "dropped", agent, step: id, name, named: true },
            ...{ from: step.went?.at ?? changed!.at, to: was.end },
            ...placed(was.call),
          },
        ],
      });
    }
  }

  // Two of a name in one group are told apart by who does them.
  for (const { lanes } of groups) {
    const ahead = lanes.flatMap(({ pieces }) => pieces.filter((one) => one.look === "ahead"));
    for (const piece of ahead)
      piece.alike =
        piece.named &&
        ahead.some((one) => one.named && one.name === piece.name && one.step !== piece.step);
  }
  return groups;
}

/** The paired computers that some lanes have conversations of, each once. */
export function placesOf(
  lanes: readonly Pick<Lane, "id">[],
  calls: Pick<Scene, "calls">["calls"],
): Place[] {
  const all = new Map<string, Place>();
  for (const { id } of lanes) {
    const place = calls.find((call) => call.id === id)?.place;
    if (place && !all.has(place.computer)) all.set(place.computer, place);
  }
  return [...all.values()];
}

/** The pieces of a lane that are seen between two times. */
export function within(pieces: readonly Piece[], from: number, to: number, now: number): Piece[] {
  const endOf = ({ to: end }: Piece) => end ?? now;
  // What was done lies side by side, so the ends are in order too. What is expected of steps that
  // nobody is there for does not, and stands behind it.
  let low = 0;
  let high = pieces.findLastIndex(({ look }) => look !== "ahead") + 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (endOf(pieces[middle]!) < from) low = middle + 1;
    else high = middle;
  }
  const seen: Piece[] = [];
  for (let i = low; i < pieces.length; i++) {
    const piece = pieces[i]!;
    if (piece.from >= to) break;
    const isIn = piece.look === "end" ? piece.from >= from : endOf(piece) > from;
    if (isIn) seen.push(piece);
  }
  return seen;
}

/** What an agent does, as the rows by agent say it. */
export type Does =
  | "read"
  | "plan"
  | "edit"
  | "check"
  | "failed"
  | "bench"
  | "works"
  | "waits"
  | "stopped"
  | "limit"
  | "idle"
  | "turn"
  | "done"
  | "silent";

const WORDS: Partial<Record<Part["kind"], Does>> = {
  ...{ read: "read", plan: "plan", edit: "edit", check: "check", bench: "bench" },
};

/** The one thing to say of the conversations of an agent: its work, else what holds it. */
export function doesOf(
  agent: Tool,
  { calls, steps, end, plan }: Pick<Scene, "calls" | "steps" | "end" | "plan">,
  done: readonly SceneClip[],
): Does {
  const all = calls.filter((call) => call.agent === agent);
  // Of one whose computer is away nobody hears what it does.
  const own = all.filter(({ place }) => place?.away == null);
  if (own.length === 0 && all.length > 0) return "silent";
  const ids = new Set(own.map(({ id }) => id));
  const works = own.find(({ state }) => state === "working");
  if (works) {
    const part = done
      .findLast(({ call, kind, to }) => call === works.id && kind === "work" && to === null)
      ?.parts.at(-1);
    if (part?.kind === "check" && part.ok === false) return "failed";
    return (part && WORDS[part.kind]) ?? "works";
  }
  if (own.some(({ state }) => state === "waiting")) return "waits";
  if (own.some(({ limit, ended }) => limit != null && ended === null)) return "limit";
  const isOf = (step: (typeof steps)[number]) => step.calls.some((call) => ids.has(call));
  if (steps.some((step) => step.look === "stopped" && isOf(step))) return "stopped";
  if (plan?.state === "proposed") return "idle";
  const isToDo = steps.some(
    ({ id, look }) => look === "todo" && ids.has(end?.steps[id]?.call ?? ""),
  );
  return isToDo ? "turn" : "done";
}
