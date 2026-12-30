// The story of the reference (docs/design/canvas-timeline/demo) at each of its scenes. The demo works
// out every value of its screens from a scenario, with an engine that knows nothing of a page: both
// are read here as they are, and so is the list of the scenes, which says when each one is and what
// was answered by then. Nothing is copied by hand, so a scene of the app and that of the reference
// tell the same.
//
// The demo counts minutes from the moment the plan came. `at` of ../drafts.ts makes a time of them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import type { Mode } from "../../../shared/bridge.ts";
import type { StepSize } from "../../../shared/plan.ts";
import { at, type Language, type Who } from "../drafts.ts";

const DEMO = join(import.meta.dirname, "../../../docs/design/canvas-timeline/demo/js");

// ---- what the demo knows --------------------------------------------------------------------

/** A step at a moment. The times are minutes; those that have not come are null or not there. */
export interface DemoStep {
  id: string;
  /** Its name, its feature and what the agent said of it. */
  t: string;
  f: string;
  size: StepSize;
  ag: Who[];
  conv: string;
  after: string[];
  est: number;
  d: { check: string[] };
  /** `gone`: dropped. `stop`: its conversation ended. */
  st: "todo" | "run" | "wait" | "stop" | "done" | "gone";
  /** How far it is, 0 to 1. */
  p: number;
  start: number | null;
  end: number | null;
  goneAt?: number | null;
  added?: number | null;
  why?: string;
  /** What is being done, in a few words. */
  sub?: string;
}

/** A stretch of work on one step. */
export interface DemoClip {
  id: string;
  conv: string;
  ag: Who;
  k: "read" | "plan" | "edit" | "test" | "fail" | "bench" | "wait" | "hold";
  /** What it is about: a file, or for a wait the request. */
  o: { id?: string; file?: string; sub?: string };
  s: number;
  e: number;
  /** It goes on. */
  open: boolean;
  first: boolean;
}

export interface DemoEvent {
  t: number;
  k: string;
  id: string;
  conv: string;
  text?: string;
  pass?: number;
  total?: number;
}

/** What a step writes into one file from `s` to `e`, with the moments it was saved. */
export interface DemoEdit {
  id: string;
  /** `work` is the folder of the project, everything else a copy. */
  tree: string;
  file: string;
  s: number;
  e: number;
  saves: { t: number }[];
}

export interface DemoRequest {
  id: string;
  since: number;
  step?: string;
}

interface DemoFile {
  file: string;
  tree: string;
  add: number;
  del: number;
  isNew: boolean;
}

interface DemoNow {
  steps: Record<string, DemoStep>;
  /** The percentage of the plan and that of each feature. */
  pct: number;
  pf: Record<string, number>;
  /** How many steps count, and how many of them are done. */
  n: number;
  done: number;
  fc: { eta: number | null };
  req: DemoRequest[];
  plan: { pending: boolean; changed: boolean; changeAt: number };
  /** The end of the plan: `wait` while it can be applied. */
  z: { st: "todo" | "run" | "wait" | "done"; at: number };
  tests: { total: number };
  M: { z: { start: number; tested: number } };
}

export interface Timeline {
  at: (minute: number) => DemoNow;
  clips: (minute: number) => DemoClip[];
  events: () => DemoEvent[];
  files: (minute: number) => DemoFile[];
  /** A file as it was then; `lines` is null where there was none. */
  file: (path: string, minute: number, tree: string) => { lines: string[] | null };
  /** The same with nothing but what one feature changed in it. */
  only: (feature: string, path: string, minute: number, tree: string) => { lines: string[] | null };
}

/** A step of the two other projects, which have no engine: its name is its ID there. */
export interface FarStep {
  t: string;
  st: "todo" | "run" | "wait" | "stop" | "done";
  ag?: Who;
  /** In hundredths. */
  p?: number;
  after?: string;
  from?: number;
  size: StepSize;
}
export interface FarProject {
  id: string;
  v: string;
  T: FarStep[];
}

interface Option {
  v: Who;
  /** Its answer, and what it does in a few words. */
  t: string;
  s: string;
  long: string;
}
interface Scenario {
  T0: number;
  F: Record<"csv" | "bench" | "pkg" | "lock", string>;
  CONV: Record<string, { ag: Who; f: string }>;
  FEATS: { id: string; name: string }[];
  STEPS: Record<string, { conv: string; tree?: string; decide?: [number, string][] }>;
  /** What was changed that day before the plan, by an agent or by the person. */
  EARLIER: { t: string; ag: Who | "me"; at: number; files: string[] }[];
  REQ: {
    plan: { conv: string; keep: string[] };
    apply: { conv: string };
    dep: { conv: string; why: string; cmd: string; files: string[] };
    date: { conv: string; opts: [Option, Option]; rows: [input: string, ...answers: string[]][] };
    danger: { conv: string; cmd: string; total: number };
  };
  SHOP: FarProject & { req: { at: number; step: string; cmd: string; why: string } };
  NOTES: FarProject;
  /**
   * The day of every project: who worked at what, in hours since midnight. What goes on ends at 24.
   */
  DAY: { id: string; L: [ag: Who, name: string, times: [from: number, to: number][]][] }[];
  FIRST: { user: string; reply: string };
  project: { id: string; v: string };
}

type Answers = Record<string, { v: string; t: number } | null>;
interface World {
  inc: { id: string; t?: number } | null;
  epochs: { ans: Answers; holds: unknown[] }[];
}
type DiffLine = [mark: " " | "+" | "-", old: number | null, now: number | null, text: string];

interface Demo {
  sc: Scenario;
  repo: {
    /** The files before that day, and before the plan. */
    old: Record<string, string[] | undefined>;
    base: Record<string, string[] | undefined>;
    diff: (from: string[] | null, to: string[] | null) => DiffLine[];
    count: (lines: DiffLine[]) => { add: number; del: number };
  };
  engine: {
    ORDER: string[];
    freshWorld: () => World;
    timeline: (world: World) => Timeline & { E: { M: object }[] };
    edits: (all: object) => DemoEdit[];
  };
  /** The words of the demo in English. What it does not translate an agent wrote. */
  EN: Record<string, string | undefined>;
}

/** A line of the demo's list of scenes. Without `mode` both modes have it. */
interface DemoScene {
  id: string;
  mode?: Mode;
  clock?: number;
  ans?: Answers;
  holds?: unknown[];
  inc?: { id: string; t?: number };
  project?: string;
  /** The view in the place of the screen, in both modes. */
  page?: string;
  /** The earlier minute that is looked at. */
  at?: number;
  L?: DemoChosen["lite"];
  P?: DemoChosen["pro"];
}

/** What the person chose on screen at a scene, by the names of the demo (`blankL`, `blankP` of store.js). */
export interface DemoChosen {
  page: string | null;
  at: number | null;
  lite: { zoom?: number; focus?: string };
  /** `big`: only the timeline. `sel`: a step. `chg`: the feature whose change is open. `a`: the minute at the left edge. */
  pro: {
    tab?: string;
    page?: string;
    big?: boolean;
    sel?: string;
    chg?: string;
    file?: string;
    a?: number;
  };
}

const read = (name: string) => readFileSync(join(DEMO, name), "utf8");

/** The part of a script from one text to the next one. */
function part(script: string, from: string, to: string): string {
  const start = script.indexOf(from);
  const end = script.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`The demo no longer has ${from} … ${to}`);
  return script.slice(start, end);
}

function readDemo(): { demo: Demo; scenes: DemoScene[] } {
  const context = createContext({});
  for (const name of ["files.js", "scenario.js", "engine.js", "i18n.js"])
    runInContext(read(name), context, { filename: name });
  // The rest of that script draws the page.
  const list = part(read("store.js"), "const done42 =", "function goScene(");
  const scenes = runInContext(
    `(() => { const INF = Infinity; ${list}; return SCENES; })()`,
    context,
  ) as DemoScene[];
  return { demo: (context as { LM: Demo }).LM, scenes };
}
export const { demo, scenes } = readDemo();

// ---- the scenes -----------------------------------------------------------------------------

/**
 * The scenes of the demo that are no story of the app, and why (docs/canvas-timeline.md sections 1
 * and 9).
 */
const NOT_HERE: Record<string, string> = {
  setup: "the first setup is that of docs/desktop.md",
  "setup-agents": "the first setup is that of docs/desktop.md",
  options: "the settings are those of docs/desktop.md",
  behind: "the notifications are those of docs/desktop.md",
  limit:
    "the usage limit is read from the record of the agent and has stories of its own (limit.ts)",
  repeat: "no agent waits for an answer after a check that failed again",
};

/** The scenes of a mode, by the names the reference gives them: `lite-now`, `pro-change`. */
export const SCENES: readonly string[] = (["lite", "pro"] as const).flatMap((mode) =>
  scenes
    .filter((scene) => !(scene.id in NOT_HERE) && (scene.mode ?? mode) === mode)
    .map(({ id }) => `${mode}-${id}`),
);

/** The size of the window at a scene. The reference has one in a narrow window. */
export const sizeOfScene = (name: string) =>
  name.endsWith("-list") ? { width: 424, height: 900 } : { width: 1440, height: 900 };

/** A scene as the engine tells it. */
export interface Moment {
  mode: Mode;
  /** The clock of the window. */
  minute: number;
  /** The last minute the window heard of: before `minute` when the host is away since then. */
  heard: number;
  away: boolean;
  /** Nobody called LEMON yet. */
  before: boolean;
  /** The conversation that ended, and when. */
  ended: { conv: string; at: number } | null;
  /** The name of the project on screen. */
  project: string;
  line: Timeline;
  /** What each step wrote, also what it writes later. */
  edits: DemoEdit[];
  now: DemoNow;
  chosen: DemoChosen;
}

export function momentOf(name: string): Moment {
  const cut = name.indexOf("-");
  const [mode, id] = [name.slice(0, cut), name.slice(cut + 1)];
  const scene = scenes.find((one) => one.id === id && (one.mode ?? mode) === mode);
  if (!SCENES.includes(name) || !scene) {
    const why = NOT_HERE[id];
    throw new Error(`The story has no scene ${name}${why ? `: ${why}` : ""}`);
  }
  const { clock, ans = {}, holds = [], inc = null, project = demo.sc.project.id } = scene;
  if (clock === undefined) throw new Error(`The demo does not say when ${name} is`);

  // As `goScene` of store.js makes the world: an answer that is null was not given.
  const world = demo.engine.freshWorld();
  const [first] = world.epochs;
  if (!first) throw new Error("The demo begins with no world");
  first.ans = Object.fromEntries(
    Object.entries({ ...first.ans, ...ans }).filter(([, answer]) => answer !== null),
  );
  first.holds = holds;
  world.inc = inc;

  const line = demo.engine.timeline(world);
  const away = inc?.id === "offline";
  const heard = away ? (inc.t ?? clock) : clock;
  const [hold] = holds as { id: string; conv: string; from: number }[];
  return {
    ...{ mode: mode as Mode, minute: clock, heard, away, before: inc?.id === "before" },
    ended: hold?.id === "ended" ? { conv: hold.conv, at: hold.from } : null,
    ...{ project, line, edits: demo.engine.edits(line.E[0]!.M), now: line.at(heard) },
    chosen: {
      ...{ page: scene.page ?? null, at: scene.at ?? null },
      ...{ lite: scene.L ?? {}, pro: scene.P ?? {} },
    },
  };
}

// ---- its times and its words ----------------------------------------------------------------

/** A minute of the story as a time. */
export const time = (minute: number): number => at(demo.sc.T0 + minute);
/** The minute of a time. */
export const minuteOf = (ms: number): number => (ms - at(demo.sc.T0)) / 60_000;

/** A text of the demo in the language of the page, where the demo has it in both. */
export const said = (text: string, language: Language): string =>
  language === "en" ? (demo.EN[text] ?? text) : text;

/** The lines two versions of a file differ in. */
export const changed = (from: string[] | null, to: string[] | null) => {
  const { add, del } = demo.repo.count(demo.repo.diff(from, to));
  return { added: add, removed: del };
};
