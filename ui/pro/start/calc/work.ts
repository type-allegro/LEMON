// Work that was started in the app (docs/desktop.md sections 12.10 and 14.7): how it stands, what
// failed and what was said. Pure: no React, no DOM.
import type { AppEvent, AppRequest, Call, CallId } from "../../../../shared/app.ts";
import type { CodeRun, CodeRunAgent } from "../../../../shared/coderun.ts";
import type { Coded, Tool } from "../../../../shared/journal.ts";
import { isLost, trackKeyOf, type Track } from "../../timeline/calc/index.ts";

export type WorkState =
  | "running"
  /** An agent asks something, or the person has to choose between two versions. */
  | "waiting"
  /** The result of the copies can be applied. */
  | "ready"
  | "applying"
  | "applied"
  /** The turn of an agent in the folder of the project ended. */
  | "done"
  | "paused"
  | "interrupted"
  | "failed"
  | "stopping"
  | "stopped"
  | "discarded"
  /** Its result is looked at again, on the folder as it is now. */
  | "checking";

const OVER: Readonly<Record<string, WorkState>> = {
  approved: "applied",
  rejected: "discarded",
  cancelling: "stopping",
  cancelled: "stopped",
  superseded: "checking",
};
/** An agent LEMON does not start again by itself: after three attempts, a restart, or a stop. */
const GAVE_UP: ReadonlySet<string> = new Set(["failed", "lost", "cancelled"]);

/** In the order of time: a track has a lane for each agent. */
export const eventsOf = ({ lanes }: Track): AppEvent[] =>
  lanes.flatMap(({ events }) => events).sort((a, b) => a.at - b.at || a.id - b.id);

const agentOf = ({ agents }: CodeRun, letter: string | null) =>
  agents.find((agent) => agent.letter === letter);

/** The last Run that a Run goes on in, as long as `goesOn` says so of the one before it. */
function followed(
  runs: readonly CodeRun[],
  run: string,
  goesOn: (run: CodeRun) => boolean,
): CodeRun | null {
  let last = runs.find(({ id }) => id === run) ?? null;
  for (let left = runs.length; left > 0 && last?.successor && goesOn(last); left--) {
    const { successor } = last;
    const next = runs.find(({ id }) => id === successor);
    if (!next) break;
    last = next;
  }
  return last;
}

/**
 * The Run a result stands in: one that is checked again goes on in another Run. One that was applied
 * stays where it is. What its approval left out has a Run of its own (`restOf`).
 */
export const newestOf = (runs: readonly CodeRun[], run: string): CodeRun | null =>
  followed(runs, run, ({ applied }) => applied === null);

/** What became of the files that an approval left out (docs/inside.md section 5). */
export interface RestAt {
  /** The Run they wait in, or in which that ended. */
  run: CodeRun;
  state: "waits" | "applied" | "discarded";
  /** How many files these are. */
  count: number;
  /** When they were applied or discarded. Null while they wait. */
  at: number | null;
}

/** In these states of its Run a rest is gone. */
const DISCARDED: ReadonlySet<string> = new Set(["rejected", "cancelled", "cancelling"]);

/** How the files stand that a Run has as the rest of another one. Null for every other Run. */
export function restAt(run: CodeRun): RestAt | null {
  const { applied, rest, state, updatedAt } = run;
  if (!rest) return null;
  if (applied) return { run, state: "applied", count: applied.files.length, at: applied.at };
  const count = rest.files.length;
  return DISCARDED.has(state)
    ? { run, state: "discarded", count, at: updatedAt }
    : { run, state: "waits", count, at: null };
}

/**
 * What the approval of a Run left out, however often that was checked again or applied in part since.
 * Null when nothing was left out, and until the host told of the Run of the rest.
 */
export function restOf(runs: readonly CodeRun[], run: string): RestAt | null {
  const last = followed(runs, run, () => true);
  return last && last.id !== run ? restAt(last) : null;
}

/** The Run in which files of this work were applied last: this one, or the one whose rest it has. */
export const appliedIn = (runs: readonly CodeRun[], run: CodeRun): CodeRun =>
  run.applied || !run.rest ? run : (runs.find(({ id }) => id === run.rest?.of) ?? run);

/** A Run and the ones whose results it has, the newest first. */
function lineOf(runs: readonly CodeRun[], run: string | null): CodeRun[] {
  const line: CodeRun[] = [];
  let next = runs.find(({ id }) => id === run);
  while (next && !line.includes(next)) {
    line.push(next);
    const { id } = next;
    next = runs.find(({ successor }) => successor === id);
  }
  return line;
}

/**
 * The open request the work waits for: of the chosen agent, else of the Run. An agent goes on without
 * the answer to some of its questions (section 7.4): the work does not wait for one.
 */
export const waitsFor = (
  open: readonly AppRequest[],
  call: string | null,
  run: string | null,
): AppRequest | undefined =>
  open.find((request) => request.via !== "run" && request.call === call && !request.goesOn) ??
  open.find(({ detail }) => detail.kind === "conflict" && detail.run === run);

/** The open request a Run waits for: of any of its agents, else of its result. */
export function waitsIn(
  open: readonly AppRequest[],
  calls: readonly Call[],
  run: string,
): AppRequest | undefined {
  const own = calls.find(
    (call) => call.run === run && open.some((one) => one.call === call.id && !one.goesOn),
  );
  return waitsFor(open, own?.id ?? null, run);
}

export interface WorkAt {
  /** Null for work in the folder of the project. */
  run: CodeRun | null;
  /** The agent of the Run that is chosen. */
  letter: string | null;
  /** The conversation of the work. Null asks how the result of the Run itself stands. */
  call: Call | null;
  /** A request of it is open. */
  asked: boolean;
  /** The Run has the result of an older one, and no agent works in it. */
  isPast?: boolean;
  /** Of work in the folder. */
  last?: Last;
}

/** How the last instruction of a conversation in the folder stands, by what was recorded. */
export interface Last {
  /** The agent did not finish it. */
  isCut: boolean;
  /** Its program went away with LEMON or the computer. */
  isInterrupted: boolean;
  /** What went wrong: in the words of the agent, else how its program ended. */
  error: Coded | null;
}

export const WHOLE: Last = { isCut: false, isInterrupted: false, error: null };
/** An error ended the turn of the agent. */
const FAILED = "event.session.failed";

export function stateOf(at: WorkAt): WorkState {
  const { run, letter, call, asked, isPast = false, last = WHOLE } = at;
  if (!run) return stateOfCall(call, asked, last);
  // The host names the Run of the rest with a conversation whose result was applied in part. Its work is
  // applied, whatever becomes of the rest.
  if (call && run.rest) return "applied";
  const over = OVER[run.state];
  if (over) return over;
  if (run.interrupted || run.state === "interrupted") return "interrupted";
  if (run.state === "applying") return "applying";
  if (GAVE_UP.has(agentOf(run, letter)?.state ?? "")) return "failed";
  if (run.state === "blocked") return run.block === "mergeConflict" ? "waiting" : "failed";
  if (asked) return "waiting";
  if (run.hold) return "paused";
  if (run.state === "verified") return "ready";
  return isPast ? "checking" : "running";
}

/** What was finished stays so when its conversation has ended since. */
function stateOfCall(call: Call | null, asked: boolean, last: Last): WorkState {
  const { isCut, isInterrupted, error } = last;
  if (call?.ended) {
    if (isCut && isInterrupted) return "interrupted";
    // An error after a finished instruction kept the next message from the agent.
    return isCut || error ? "stopped" : "done";
  }
  if (asked || call?.state === "waiting") return "waiting";
  if (call?.state !== "idle") return "running";
  return isCut ? "stopped" : "done";
}

/**
 * How the last instruction of a conversation stands. A message that did not arrive is none, and neither
 * is one whose turn is not confirmed. One that was written into a turn is, whether the agent confirmed it
 * or not: that turn is told of it. How the program ended is told where it ended an instruction or lost a
 * message: one that had finished and waited leaves its work finished. An error after which the agent went
 * on by itself (`docs/extension.md` section 11.2) has ended nothing, and neither has the end of LEMON or
 * the computer while the agent waited.
 */
export function lastOf(events: readonly AppEvent[], call: CallId): Last {
  /** What was told of the conversation itself since then, the newest first. */
  const told: AppEvent[] = [];
  /** When the agent said its last words. A turn that it finished ends with some. */
  let words = 0;
  let hasLost = false;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.call !== call) continue;
    if (event.kind === "session") told.push(event);
    if (event.kind === "message" && !event.subagent) words = Math.max(words, event.at);
    if (event.kind !== "prompt") continue;
    if (isLost(event)) {
      hasLost = true;
      continue;
    }
    if (event.unsure === "start") continue;
    const isCut = event.stopped !== undefined;
    const ended = event.stopped ?? words;
    // The turn before it can have ended after it was sent: how that one ended is told of that one.
    const own = told.filter(
      ({ prompt, text, at }) =>
        (prompt === null || prompt >= event.id) && !(text.code === FAILED && at < ended),
    );
    const [newest] = own;
    const isInterrupted = newest?.text.code === "event.session.interrupted" && newest.at <= ended;
    const said = own.find(({ text }) => text.code === FAILED)?.text;
    const left = newest?.ok === false ? newest.text : null;
    return { isCut, isInterrupted, error: isCut || hasLost ? (said ?? left) : null };
  }
  return WHOLE;
}

export interface Part {
  call: CallId;
  tool: Tool;
  /** Its letter in the Run, null for work in the folder and while the Run is not known. */
  letter: string | null;
  /** The name of its copy (section 12.10). */
  copy: string | null;
  /** The conversation ended with an older copy: this one has only its result (section 12.8). */
  isPast: boolean;
}

const recordedIn = (track: Track) => new Set(eventsOf(track).map(({ call }) => call));

/** The instruction that an event follows. */
const askedBy = ({ id, kind, prompt }: AppEvent) => prompt ?? (kind === "prompt" ? id : null);

/** The conversations of the work that this one belongs to: all of its Run, in the folder itself alone. */
export function callsIn(calls: readonly Call[], call: CallId): Call[] {
  const run = calls.find(({ id }) => id === call)?.run ?? null;
  return calls.filter((one) => (run === null ? one.id === call : one.run === run));
}

/**
 * The first instruction of work in a copy, which all agents of its Run follow at whatever step of the
 * plan. Null in the folder: there every message begins a track of its own, and together they are one
 * conversation.
 */
export function firstOf(track: Track, calls: readonly Call[], call: CallId): number | null {
  const own = callsIn(calls, call);
  if (own.every(({ run }) => run === null)) return null;
  const agents = new Set<CallId | null>(own.map(({ id }) => id));
  const its = eventsOf(track).find((event) => agents.has(event.call) && askedBy(event) !== null);
  return its ? askedBy(its) : null;
}

/**
 * Whether an event is one of the work with this conversation. No track has all of them: what an agent
 * did at a step of the plan stands on the track of that step.
 */
export const isInWork =
  (first: number | null, call: CallId) =>
  (event: AppEvent): boolean =>
    first === null ? event.call === call : askedBy(event) === first;

/**
 * The Run the work of a track stands in, null for work in the folder of the project. More than one piece
 * of work can stand at a step: that of the `meant` conversation counts, else one in a copy.
 */
export function runOf(
  track: Track,
  calls: readonly Call[],
  meant: CallId | null = null,
): string | null {
  const recorded = recordedIn(track);
  const started = calls.filter(({ origin }) => origin === "app");
  const its =
    started.find(({ id }) => id === meant) ??
    started.find(({ id, run }) => run !== null && recorded.has(id));
  return its?.run ?? null;
}

/** The agents of the work, each with its conversation, in the order of the Run. */
export function partsOf(
  track: Track,
  calls: readonly Call[],
  runs: readonly CodeRun[],
  meant: CallId | null = null,
): Part[] {
  const recorded = recordedIn(track);
  const run = runOf(track, calls, meant);
  const here = calls.filter((call) => call.origin === "app" && call.run === run);
  // One of two agents may have begun before anything of the other is recorded.
  const own = run === null ? here.filter(({ id }) => recorded.has(id)) : here;
  const line = lineOf(runs, run);
  const agents = line[0]?.agents ?? [];
  const isOf = (call: Call) => (agent: CodeRunAgent) =>
    agent.session === call.session && agent.tool === call.agent;
  const homeOf = (call: Call) => line.find((one) => one.agents.some(isOf(call)));
  const letterOf = (call: Call) => homeOf(call)?.agents.find(isOf(call))?.letter;
  // An agent whose session the Run does not name yet is known by its tool.
  const named = new Set(own.map(letterOf));
  const unnamed = agents.filter(({ letter }) => !named.has(letter));
  const parts = new Map<string, Part>();
  // The last call first: of an agent that began anew the newer conversation counts.
  for (const call of own) {
    const at = unnamed.findIndex(({ tool }) => tool === call.agent);
    const letter = letterOf(call) ?? unnamed.splice(at, at < 0 ? 0 : 1)[0]?.letter ?? null;
    if ((letter === null && agents.length > 0) || parts.has(letter ?? call.id)) continue;
    const home = homeOf(call);
    parts.set(letter ?? call.id, {
      ...{ call: call.id, tool: call.agent, letter },
      copy: line[0] ? (agentOf(line[0], letter)?.branch.replace(/^lemonade\//, "") ?? null) : null,
      isPast: home !== undefined && home !== line[0],
    });
  }
  const placeOf = ({ letter }: Part) => agents.findIndex((agent) => agent.letter === letter);
  return [...parts.values()].sort((a, b) => placeOf(a) - placeOf(b));
}

/**
 * The agent that a conversation is of. One in whose place a newer one goes on is not among the parts: it
 * is known by its program, unless both agents have the same.
 */
export function partFor(parts: readonly Part[], call: CallId | null): Part | undefined {
  const same = parts.filter(({ tool }) => call?.startsWith(`${tool}/`));
  return parts.find((part) => part.call === call) ?? (same.length === 1 ? same[0] : undefined);
}

export interface Failure {
  /** The host's sentence; null when it is a check of the merged result, or nobody said. */
  what: Coded | null;
  check: { command: string; output: string } | null;
  /** The agent that tries again, by its letter. */
  again: string;
}

/** What failed: of the chosen agent, else of the merged result, else of another agent. */
export function failureOf(run: CodeRun, letter: string | null): Failure {
  const gaveUp = (agent: CodeRun["agents"][number] | undefined): Failure | null =>
    agent && GAVE_UP.has(agent.state)
      ? { what: agent.failure, check: null, again: agent.letter }
      : null;
  // For the merged result it is the agent that began first (12.10).
  const again = run.agents[0]?.letter ?? "";
  const { verification } = run;
  return (
    gaveUp(agentOf(run, letter)) ??
    (verification && !verification.passed
      ? {
          what: null,
          check: { command: verification.command, output: verification.output },
          again,
        }
      : null) ??
    gaveUp(run.agents.find(({ state }) => GAVE_UP.has(state))) ?? {
      ...{ what: run.notice, check: null, again },
    }
  );
}

// ---- the messages ---------------------------------------------------------------------------

export interface Said {
  /** The event. */
  id: number;
  at: number;
  /** Null for the person. */
  who: Tool | null;
  /** The person's answer to a question of the agent (section 7.4), which nobody typed as a message. */
  answers?: true;
  /** The person wrote it before this conversation began, and LEMON gave it to it. */
  given?: true;
  /** The agent never got it. */
  lost?: true;
  /** The agent has not confirmed it. */
  unsure?: true;
  text: Coded;
}

/**
 * What an agent changed or deleted. What it was not let write, what failed and what lies outside of the
 * project are events of the same kind.
 */
const changedBy = ({ kind, ok, files, deleted }: AppEvent): readonly string[] =>
  kind === "edit" && ok !== false ? [...files, ...deleted] : deleted;

/**
 * The task at which the changes of work in the folder stand: the one on screen, else that of the last
 * change, as a step of the plan. Work that changed nothing says so at its own.
 */
export function changesAt(
  task: string,
  work: readonly AppEvent[],
  steps: ReadonlySet<string>,
): string {
  const changes = work.filter((event) => changedBy(event).length > 0);
  const tasks = changes.map((event) => trackKeyOf(event, steps));
  return tasks.includes(task) ? task : (tasks.at(-1) ?? task);
}

/**
 * This conversation and those in whose place it began: with the last words that an agent got, those of
 * `calls`, it goes on in a new one. The `first` words are those of every agent.
 */
function lineTo(events: readonly AppEvent[], call: CallId, first?: AppEvent): Set<CallId | null> {
  const line = new Set<CallId | null>([call]);
  for (const event of [...events].reverse())
    if (event.kind === "prompt" && event !== first && event.calls?.some((one) => line.has(one)))
      line.add(event.call);
  return line;
}

/** What the person and one agent said to each other in `events`, the oldest first. */
export function saidIn(events: readonly AppEvent[], call: CallId): Said[] {
  const isOwn = (event: AppEvent) =>
    event.call === call && (event.kind === "prompt" || event.kind === "message");
  // Both agents of a Run got the first instruction; where it was recorded once, it belongs to both.
  const first = events.find(({ kind }) => kind === "prompt");
  const own = events.find(isOwn);
  const has = own?.kind === "prompt" && own.text.text === first?.text.text;
  // One that began in the place of another got what the person had written to that one too, but for
  // what did not arrive there, or was never begun with (12.10).
  const line = lineTo(events, call, first);
  const isGiven = (event: AppEvent) => {
    if (event.kind !== "prompt" || event.call === call) return false;
    if (event === first) return !has;
    return line.has(event.call) && event.calls?.length !== 0 && event.unsure !== "start";
  };
  const all = events.filter((event) => isOwn(event) || isGiven(event));
  return all.map((event) => {
    const { id, at, kind, actor, text } = event;
    if (isGiven(event)) return { id, at, who: null, given: true, text };
    if (isLost(event)) return { id, at, who: null, lost: true, text };
    if (event.unsure) return { id, at, who: null, unsure: true, text };
    if (kind === "prompt") return { id, at, who: null, text };
    if (actor === "person") return { id, at, who: null, answers: true, text };
    return { id, at, who: call.slice(0, call.indexOf("/")) as Tool, text };
  });
}

/** A message to an agent, as far as its place in the conversation goes. */
interface Sent {
  /** The last event that was known when it was sent. */
  after: number;
  /** Its own, once that is known. */
  event: number | null;
}

/**
 * The events of the messages that the host has recorded by now: each newer message of the person is one
 * of them, so two with the same words stay two. Their answer to a question is none, and what LEMON gave
 * to the conversation was not written to it.
 */
export function recordedAs<S extends Sent>(
  sent: readonly S[],
  said: readonly Said[],
): Map<S, number> {
  const known = new Set(sent.map(({ event }) => event));
  const isNew = ({ id, who, answers, given }: Said) =>
    who === null && !answers && !given && !known.has(id);
  const left = said.filter(isNew);
  const found = new Map<S, number>();
  for (const one of sent) {
    if (one.event !== null) continue;
    const place = left.findIndex(({ id }) => id > one.after);
    if (place >= 0) found.set(one, left.splice(place, 1)[0]!.id);
  }
  return found;
}

// ---- a new task -----------------------------------------------------------------------------

/** What the menu of a file puts into the text of a new task. */
export const begunWith = (file: string): string => `${file}: `;

/** The text of a new task that was begun from the menu of a file: what was typed before stays. */
export function withFile(text: string, file: string): string {
  if (text.trim() === "") return begunWith(file);
  return text.includes(file) ? text : `${text.trimEnd()}\n${begunWith(file)}`;
}
