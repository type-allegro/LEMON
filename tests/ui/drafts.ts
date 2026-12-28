// The scripts the approved screens are drawn with (docs/design/app), read as data: the texts, the
// plan, the tracks and the changes of the made-up project. Nothing is copied by hand, so a screen and
// its draft show the same.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import type { Tool } from "../../shared/journal.ts";

export type Language = "en" | "ko";
export type Pair = readonly [en: string, ko: string];
export type Who = "cc" | "cx" | "cu";

const DRAFTS = join(import.meta.dirname, "..", "..", "docs", "design", "app");
const read = (path: string) => readFileSync(join(DRAFTS, path), "utf8");

// ---- the plan of Lite -----------------------------------------------------------------------

export interface DraftStep {
  at: [column: number, y: number];
  w: number;
  t: Pair;
  from?: string[];
  why?: Pair;
  under?: string;
}
export interface DraftWork {
  p: number;
  who: Who[];
  n: number;
  now: Pair;
  wait?: number;
}
export interface Moment {
  ids: string[];
  st: Record<string, 1 | DraftWork>;
  /** The steps that came just now, with their reason above. */
  fresh?: string[];
  gone?: string;
  was?: number;
  all?: number;
}
export type FarStep = [
  column: number,
  row: number,
  part: number,
  name: Pair,
  from?: string,
  who?: Who,
];

// ---- the day of Pro -------------------------------------------------------------------------

export interface DraftFile {
  p: string;
  /** What the agent says about it. The person's own edits have none. */
  why?: Pair | null;
  /** The number of its first line. */
  from: number;
  isNew?: 1;
  /** Its lines behind " ", "+" or "-"; `@14` goes on at line 14. */
  d: string[];
}
interface DraftDecision {
  text: Pair;
  says?: Pair;
  used: string;
}
/** `[from, to, what, sign]` in minutes since midnight; 0: it goes on. */
export type DraftClip = [from: number, to: number, what: string, sign?: string];
export interface DraftTrack {
  who: Who[];
  lanes: [who: Who, clips: DraftClip[]][];
  /** What LEMON did with the copies of all. */
  join?: DraftClip[];
}
/** By task, and within it by agent. */
type DraftTicks = Record<string, Partial<Record<Who | "both", number[]>>>;

interface Drafts {
  S: Record<string, DraftStep>;
  ROWS: Record<string, Pair>;
  M: Record<number, Moment>;
  /** Who finished the two steps that were done beside each other. */
  TWIN: Record<string, Who>;
  BIG: Record<string, FarStep>;
  CHANGES: Record<string, { files: DraftFile[] }>;
  TASKS: Record<string, { title: Pair; story: { t: string; x: Pair }[] }>;
  DECISIONS: Record<string, DraftDecision>;
  /** What each agent says of its version of csv.mjs. */
  SIDES: { who: Who; gets: Pair; says: Pair; code: string }[];
  /** The tracks at 14:31 and at 14:35, and the ticks of both. */
  RUN: Record<string, DraftTrack>;
  LATER: Record<string, DraftTrack>;
  EV: DraftTicks;
  /** The large project: its areas, their folders and how many files each has; its tracks. */
  SHOP: [area: string, folders: [name: string, files: number][]][];
  SHOPRUN: Record<string, DraftTrack>;
  SHOPN: Record<string, Pair>;
}

/** The part of a script from one text to the next one. */
function part(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`The drafts changed: no "${from}" before "${to}"`);
  return source.slice(start, end);
}

function readDrafts(): Drafts {
  const lite = read("screens/lite.js");
  const pro = read("screens/pro.js");
  const more = read("screens/more.js");
  const context = createContext({ window: {} });
  runInContext(read("data.js"), context);
  // As text, so that no object of the other context comes back.
  const all = runInContext(
    `(() => {
      const L = (en, ko) => [en, ko];
      ${part(lite, "const ROWS =", "const UP =")}
      ${part(lite, "const FIRST =", "const done =")}
      ${part(lite, "const done =", "const share =")}
      ${part(lite, "const BIG =", "const big =")}
      ${part(pro, "const EV =", "function tracks(")}
      ${part(more, "const SHOP =", "const OPEN =")}
      ${part(more, "const SHOPRUN =", "const shopAsk =")}
      const { CHANGES, DECISIONS, SIDES, TASKS } = window;
      return JSON.stringify({
        ROWS, S, M, TWIN, BIG, EV, RUN, LATER, SHOP, SHOPRUN, SHOPN, CHANGES, DECISIONS, SIDES, TASKS,
      });
    })()`,
    context,
  ) as string;
  return JSON.parse(all) as Drafts;
}
export const drafts = readDrafts();

// ---- the words of both ----------------------------------------------------------------------

/** The day of the drafts, in the time zone of this computer. */
const DAY = new Date(2026, 11, 25).getTime();
/** A time of that day, in minutes since midnight as the drafts count. */
export const at = (minute: number): number => DAY + Math.round(minute * 60_000);

export const sayIn =
  (language: Language) =>
  (pair: Pair): string =>
    pair[language === "ko" ? 1 : 0];
/** The drafts write code as `[[npm test]]`, a person between backticks. */
export const plain = (text: string): string => text.replace(/\[\[(.*?)\]\]/g, "`$1`");

export const TOOL: Record<Who, Tool> = { cc: "claude-code", cx: "codex", cu: "cursor" };
/** The conversation that does a task: `codex/bench`. */
export const conversation = (task: string, who: Who): string => `${TOOL[who]}/${task}`;
/** Where the made-up projects are. */
export const HOME = "/home/person";
