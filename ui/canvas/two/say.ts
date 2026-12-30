// What the canvas and the timeline say of two answers to one file (docs/canvas-timeline.md section 14
// and docs/desktop.md section 7.14), worked out once for both. Pure: no React, no DOM.
import type {
  AppRequest,
  Call,
  CallId,
  Comparison,
  ConflictDetail,
  Shown,
} from "../../../shared/app.ts";
import type { CodeRunAgent } from "../../../shared/coderun.ts";
import type { Tool } from "../../../shared/journal.ts";
import { asDays } from "../../kit/days.ts";
import { differ } from "../../pro/start/calc/versions.ts";

// ---- the examples ------------------------------------------------------------------------------

export interface ExampleRow {
  input: string;
  /** What each version gives, in their order; null where it was not run. */
  gives: readonly (Shown | null)[];
  /** `open` while a version has not answered: nobody can say yet whether they differ. */
  state: "differ" | "same" | "open";
}

export const rowsOf = (of: Pick<Comparison, "examples"> | null): ExampleRow[] =>
  (of?.examples ?? []).map(({ input, sides }) => {
    // Said as the card of the request and the block of its step say them (section 12).
    const said = asDays(sides.map((side) => side?.text ?? null));
    return {
      input,
      gives: sides.map((side, i) => side && { ...side, text: said[i] ?? side.text }),
      state: sides.includes(null) ? "open" : differ(sides) ? "differ" : "same",
    };
  });

// ---- the versions ------------------------------------------------------------------------------

export interface Side {
  /** The letter a choice takes it by. */
  agent: string;
  tools: readonly Tool[];
  /**
   * What it gives for the example the request asks about: the name of its button. Null without one,
   * and then the button has the name of its agents (7.14).
   */
  answer: string | null;
  says: string | null;
  checks: { passed: number; total: number } | null;
  /** How long its agents worked, in ms. Null until the host compared the versions. */
  took: number | null;
}

/** The versions in the order of the request. What the request says is there before the comparison. */
export function sidesOf({ sides }: Pick<ConflictDetail, "sides">, of: Comparison | null): Side[] {
  const said = asDays(sides.map(({ answer }) => answer));
  return sides.map(({ agent, tools, says }, i) => {
    const known = of?.sides.find((side) => side.agent === agent);
    return {
      ...{ agent, tools, answer: said[i] ?? null },
      says: known?.says ?? says,
      checks: known?.checks ?? null,
      took: known?.took ?? null,
    };
  });
}

/** What the checks say of both: the same for all, each its own, or nothing where none is known. */
export function checksOf(sides: readonly Side[]): { all: number } | { each: Side[] } | null {
  const known = sides.filter(({ checks }) => checks !== null);
  if (known.length === 0) return null;
  const [first] = known;
  const isAll =
    known.length === sides.length &&
    known.every(({ checks }) => checks!.passed === checks!.total) &&
    known.every(({ checks }) => checks!.total === first!.checks!.total);
  return isAll ? { all: first!.checks!.total } : { each: known };
}

/**
 * The conversations whose work a version is. A version of several agents names their tools alone, so
 * only the agents that are the one of their tool are known.
 */
export function callsOf(
  { agent, tools }: Pick<Side, "agent" | "tools">,
  agents: readonly Pick<CodeRunAgent, "letter" | "tool" | "session">[],
  calls: readonly Pick<Call, "id" | "session">[],
): CallId[] {
  const own =
    tools.length > 1
      ? agents.filter(
          ({ tool }) =>
            (tools as readonly string[]).includes(tool) &&
            agents.filter((one) => one.tool === tool).length === 1,
        )
      : agents.filter(({ letter }) => letter === agent);
  const sessions = new Set(own.flatMap(({ session }) => session ?? []));
  return calls.flatMap(({ id, session }) =>
    session !== null && sessions.has(session) ? [id] : [],
  );
}

/** When the last of these pieces of work that ended before the question ended. */
export function endOf(
  work: readonly { calls: readonly CallId[]; ended: number | null }[],
  calls: readonly CallId[],
  asked: number,
): number | null {
  const ends = work.flatMap(({ calls: by, ended }) =>
    ended !== null && ended <= asked && by.some((call) => calls.includes(call)) ? [ended] : [],
  );
  return ends.length === 0 ? null : Math.max(...ends);
}

// ---- the answer --------------------------------------------------------------------------------

/** The answer this window sent and the host took. */
export interface Mine {
  /** The letter of the version, or `both` where an agent puts them together. */
  by: string;
  at: number;
  /** The person's own words, empty without them. */
  words: string;
}

export interface Taken extends Omit<Mine, "at"> {
  /** Null where nobody says when. */
  at: number | null;
  /** The person chose it, here or in the terminal. */
  isMe: boolean;
}

/** Which version was taken, by whom and when. Null while the file waits. */
export function takenOf(
  files: Comparison["files"],
  { path, ended, mine }: { path: string; ended: AppRequest["ended"]; mine: Mine | null },
): Taken | null {
  // Of a file that did not fit twice the last one is asked about.
  const by = files.findLast((file) => file.path === path)?.taken ?? mine?.by ?? null;
  if (by === null) return null;
  return {
    by,
    at: ended?.at ?? mine?.at ?? null,
    isMe: ended === null ? mine !== null : ended.by === "window" || ended.by === "terminal",
    words: mine?.by === by ? mine.words : "",
  };
}

/** What was taken as it was known at an earlier moment. */
export const takenAt = (taken: Taken | null, at: number | null): Taken | null =>
  at === null || (taken !== null && taken.at !== null && taken.at <= at) ? taken : null;

// ---- the other files ---------------------------------------------------------------------------

/** The files of the same work that wait besides this one, and the request of the next of them. */
export function othersOf(
  files: Comparison["files"],
  { id, path, runs }: { id: string; path: string; runs: readonly string[] },
  requests: readonly AppRequest[],
): { count: number; next: string | null } {
  const open = requests.flatMap(({ id: request, state, detail }) =>
    request !== id && state === "open" && detail.kind === "conflict" && runs.includes(detail.run)
      ? [{ request, path: detail.path }]
      : [],
  );
  const left = files.flatMap((file) =>
    file.taken === null && file.path !== path ? [file.path] : [],
  );
  const at = files.findLastIndex((file) => file.path === path);
  const order = [...files.slice(at + 1), ...files.slice(0, Math.max(0, at))].map(
    (file) => file.path,
  );
  const place = (one: string) => {
    const found = order.indexOf(one);
    return found < 0 ? order.length : found;
  };
  const [next] = open.sort((a, b) => place(a.path) - place(b.path));
  return {
    count: new Set([...left, ...open.map((one) => one.path)]).size,
    next: next?.request ?? null,
  };
}

// ---- a paired computer -------------------------------------------------------------------------

/** The most letters of the name of a computer in a sentence. The label `Where` cuts it by its room. */
const NAMED = 32;

export function nameIn({ name }: { name: string }): string {
  const letters = [...name];
  return letters.length > NAMED ? `${letters.slice(0, NAMED - 1).join("")}…` : name;
}
