// What the timeline reads of one recorded event (docs/desktop.md section 12.5): who did it, which
// track it belongs to and when it ended. Pure: no React, no DOM.
import type { AppEvent, Call, CallId } from "../../../../shared/app.ts";
import type { Tool } from "../../../../shared/journal.ts";

/** Who an event is shown under: an agent, the person, or `other` for LEMON's own work. */
export type Who = Tool | "person" | "other";

/** The kinds of clips. Some events make one, a command that measures speed one of its own. */
export type ClipKind = "read" | "plan" | "edit" | "check" | "run" | "bench" | "merge" | "wait";

/** Events of one kind that are at most this far apart are one clip (section 12.5). */
export const NEIGHBOUR_MS = 90_000;

const TOOLS: readonly string[] = ["claude-code", "codex", "cursor"] satisfies Tool[];
const CLIPS: ReadonlySet<string> = new Set<ClipKind>([
  "read",
  "plan",
  "edit",
  "check",
  "run",
  "merge",
  "wait",
]);

const isTool = (word: string): word is Tool => TOOLS.includes(word);

/** The kind of the clip an event makes, null for one that is a tick only. */
export function clipKindOf(event: AppEvent): ClipKind | null {
  if (event.kind === "run" && isBenchmark(event.text.args["text"])) return "bench";
  return CLIPS.has(event.kind) ? (event.kind as ClipKind) : null;
}

/** Programs that run what the next word names: a script, a file or a target. */
const RUNNERS: ReadonlySet<string> = new Set([
  ...["npm", "pnpm", "yarn", "bun", "npx", "node", "deno", "python", "python3", "py", "uv"],
  ...["poetry", "cargo", "go", "make", "just", "task", "sh", "bash", "zsh", "ruby", "php"],
  ...["java", "dotnet", "gradle", "mvn"],
]);
const BENCH = /(?:^|[^a-z])bench(?:marks?|es)?(?:$|[^a-z])/i;

/** Whether a command measures how fast something is, by the name of what it runs. */
export function isBenchmark(command: unknown): boolean {
  if (typeof command !== "string" || !/bench|hyperfine/i.test(command)) return false;
  // Before it stand a change of the folder and values of the environment.
  const own = command.split(/&&|;/).find((part) => !/^\s*(?:cd\s|$)/.test(part)) ?? "";
  const words = own.trim().split(/\s+/);
  while (/^\w+=/.test(words[0] ?? "")) words.shift();
  const [program = "", ...rest] = words;
  const name = program.slice(program.lastIndexOf("/") + 1);
  if (name === "hyperfine" || BENCH.test(name)) return true;
  if (!RUNNERS.has(name)) return false;
  const [first = "", second = ""] = rest.filter((word) => !word.startsWith("-"));
  const target = first === "run" || first === "exec" ? second : first;
  return BENCH.test(target) || rest.some((word) => /^--?bench/i.test(word));
}

/**
 * Who did it. A commit that git recorded in a conversation is its agent's, one outside of every
 * conversation is the person's.
 */
export function whoOf(event: Pick<AppEvent, "actor" | "call">): Who {
  if (isTool(event.actor)) return event.actor;
  const agent = event.call?.slice(0, event.call.indexOf("/")) ?? "";
  if (isTool(agent)) return agent;
  return event.actor === "other" ? "other" : "person";
}

/** What a track stands for: a step of the plan, an instruction, a conversation, the person. */
export type TrackKind = "step" | "prompt" | "call" | "own";

/** The name of the track of the person's own edits and commits. */
export const OWN = "own";

/**
 * The track of an event, null for one that only the list of events shows. A step the plan does not
 * have (one of an earlier plan) counts as none, so its work stands under the instruction.
 */
export function trackKeyOf(event: AppEvent, steps: ReadonlySet<string>): string | null {
  if (event.step !== null && steps.has(event.step)) return `step:${event.step}`;
  // A later message to work that was started in the app belongs to its first instruction.
  if (event.prompt !== null) return `prompt:${event.prompt}`;
  if (event.kind === "prompt") return `prompt:${event.id}`;
  // Without a task, a start of a conversation or a decision is no work: a track for it alone would
  // be an empty line.
  if (event.kind === "session" || event.kind === "decision") return null;
  if (event.call !== null) return `call:${event.call}`;
  return whoOf(event) === "person" ? OWN : null;
}

/** A check that ran. One that was not let through did not, so it says nothing of the project. */
export const isCheck = ({ kind, denied }: AppEvent): boolean => kind === "check" && !denied;

/** A message that did not arrive: nobody works at it, and its conversation is still at the one before. */
export const isLost = ({ kind, calls }: AppEvent): boolean =>
  kind === "prompt" && calls?.length === 0;

/** The kind of a track and what it names: the step, the prompt's event or the conversation. */
export function taskOf(key: string): { kind: TrackKind; id: string } {
  const at = key.indexOf(":");
  return at < 0
    ? { kind: "own", id: "" }
    : { kind: key.slice(0, at) as TrackKind, id: key.slice(at + 1) };
}

/** When the conversations that ended did. */
export type Ends = ReadonlyMap<CallId, number>;

export const endsOf = (calls: readonly Call[]): Ends =>
  new Map(calls.flatMap((call) => (call.ended ? [[call.id, call.ended.at] as const] : [])));

/**
 * When an event ended, `Infinity` while it goes on. Nothing goes on in a conversation that ended,
 * also when nobody told the end of the event: its clip would grow for ever.
 */
export function endOf(event: AppEvent, ends: Ends): number {
  const end = event.until ?? (event.call === null ? undefined : ends.get(event.call)) ?? Infinity;
  return Math.max(end, event.at);
}

export const byTime = (a: AppEvent, b: AppEvent): number => a.at - b.at || a.id - b.id;
export const byId = (a: AppEvent, b: AppEvent): number => a.id - b.id;

/** The first index of `0..length` for which `reached` is true; it stays true after that. */
export function firstIndex(length: number, reached: (index: number) => boolean): number {
  let low = 0;
  let high = length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (reached(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The first event at `at` or later. */
export const eventIndex = (events: readonly AppEvent[], at: number): number =>
  firstIndex(events.length, (i) => events[i]!.at >= at);
