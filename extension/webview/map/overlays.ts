// Pure overlay indexing and display helpers for the Project Map webviews.
import type { ChangeFile } from "../../src/shared/changes";
import type { FlowNode } from "../../src/shared/flow";
import type { Coded } from "../../src/shared/journal";
import type { MapOverlays, TestFileResult } from "../../src/shared/messages";
import { formatDate, t, tc } from "../l10n";

/** What an agent does at a node now; `path` is the file it names, when the extension sent it. */
/** The newest of what agents edit or read now; of two at one moment, the one that came last. */
export function newestTouch<T extends { at: number }>(
  touches: readonly T[] | null | undefined,
): T | undefined {
  return touches?.reduce<T | undefined>((a, b) => (a && a.at > b.at ? a : b), undefined);
}

export interface LiveTouch {
  tool: string;
  at: number;
  lines?: [number, number];
  path?: string;
}

/**
 * One stretch of the agent path as the trail writes it (section 12.7): steps the agent walked once,
 * or a run of steps it walked `times` times over in a row (`core → report → storage` three times).
 */
export interface PathRun {
  /** The boxes of the stretch in order, each with its number on the trail. */
  steps: { node: string; number: number }[];
  /** How many times in a row the agent walked these steps: 1 when once. */
  times: number;
}

/**
 * The agent path folded where it repeats itself (G8-DESIGN-5 N5-P2-11): a stretch of boxes the agent
 * walks again and again in a row is one run, written once with how many times, so the trail reads
 * `① core ② report ③ storage ×3, now` instead of nine numbered steps and each box carries one number.
 * From each step on, the stretch that repeats over the most steps is taken (the shorter one when two
 * cover as many), at least twice in a row; a box the path comes back to only later keeps both
 * numbers (`2, 5`, `map-modules-*.png`). The numbers run on across the runs.
 */
export function foldPath(nodes: readonly string[]): PathRun[] {
  const runs: PathRun[] = [];
  const same = (a: number, b: number, len: number) => {
    for (let k = 0; k < len; k++) if (nodes[a + k] !== nodes[b + k]) return false;
    return true;
  };
  let number = 0;
  let i = 0;
  while (i < nodes.length) {
    let best: { len: number; times: number } | null = null;
    for (let len = 1; i + 2 * len <= nodes.length; len++) {
      let times = 1;
      while (i + (times + 1) * len <= nodes.length && same(i, i + times * len, len)) times++;
      if (times >= 2 && (!best || times * len > best.times * best.len)) best = { len, times };
    }
    const len = best?.len ?? 1;
    runs.push({
      steps: nodes.slice(i, i + len).map((node) => ({ node, number: ++number })),
      times: best?.times ?? 1,
    });
    i += len * (best?.times ?? 1);
  }
  return runs;
}

export interface IndexedOverlays {
  editing: Map<string, LiveTouch>;
  reading: Map<string, LiveTouch>;
  /**
   * The numbers each box carries on the agent path, as the folded trail numbers its steps
   * (`pathRuns`): `2, 5` on a box the path comes back to later, one number on each box of a run
   * the agent repeated.
   */
  pathSteps: Map<string, number[]>;
  /** The agent path folded where it repeats itself (`foldPath`), as the trail writes it. */
  pathRuns: PathRun[];
  /**
   * The order the agent walked the boxes in, every step numbered (1, 2, 3… over the whole path):
   * the stretches of the path no import line joins are drawn from it (`pathStepLines`), the step
   * back to the start of a repeated run among them.
   */
  pathOrder: Map<string, number[]>;
  /**
   * The lines the agent path runs along, as `from->to` keys of graph edges. A step runs along a
   * line whichever way the import between its two boxes points: an agent that reads a module and
   * then the file that imports it walks that import backwards, and its path still follows the line
   * (G8-DESIGN-3 N3-P2-36), so both keys of each step are here.
   */
  pathEdges: Set<string>;
  pathTool: string | null;
  checks: Map<string, { state: "passed" | "failed" | "stale"; text: Coded }>;
  /** What each tests box says of its files, where the overlays have it. */
  tests: Map<string, TestsBox>;
  decisions: Map<string, { decided: number; assumptions: number }>;
  changed: Map<string, Coded>;
  runs: Map<string, { run: number; tool: string; text: Coded }[]>;
  desktop: Map<string, string[]>;
  approvals: Set<string>;
}

export type TestsBox = Omit<NonNullable<MapOverlays["tests"]>[number], "node">;

/**
 * What a tests box says of its test files, on every map (section 12.7): what the overlays decided,
 * else the results of the graph.
 */
export function testsBox(node: FlowNode, tests: IndexedOverlays["tests"]): TestsBox {
  return tests.get(node.id) ?? { files: node.tests ?? [], since: null };
}

const ORDER: readonly TestFileResult[] = ["failed", "not-run", "stale", "passed"];

/** The files a tests box has room for: those that did not pass first, so none of them is hidden. */
export function shownTests({ files }: TestsBox, room: number): TestsBox["files"] {
  const rank = ({ result }: TestsBox["files"][number]) => ORDER.indexOf(result);
  return [...files].sort((a, b) => rank(a) - rank(b)).slice(0, room);
}

/**
 * What a tests box says in words: its marks are hidden from screen readers, so its label says the
 * same on every map. Nothing without a test file.
 */
export function testsWords({ files, since }: TestsBox): string[] {
  if (files.length === 0) return [];
  const count = (result: TestFileResult) => files.filter((file) => file.result === result).length;
  const [failed, notRun] = [count("failed"), count("not-run")];
  const words: string[] = [];
  if (failed > 0) words.push(t("map.mini.testsFailed", { count: failed }));
  if (notRun > 0) words.push(t("map.mini.testsNotRun", { count: notRun }));
  if (since !== null) words.push(tc(staleSince(since)));
  return words.length > 0 ? words : [t("flow.overlay.checksPassed")];
}

/** `Checks stale since <time>` of a tests box. */
export function staleSince(since: number): Coded {
  return { code: "flow.overlay.checksStale", args: { time: since }, text: "Checks stale" };
}

export function indexOverlays(overlays: MapOverlays | null | undefined): IndexedOverlays {
  const editing = new Map<string, LiveTouch>();
  const reading = new Map<string, LiveTouch>();
  const pathSteps = new Map<string, number[]>();
  const pathOrder = new Map<string, number[]>();
  let pathRuns: PathRun[] = [];
  const pathEdges = new Set<string>();
  const checks = new Map<string, { state: "passed" | "failed" | "stale"; text: Coded }>();
  const tests = new Map<string, TestsBox>();
  const decisions = new Map<string, { decided: number; assumptions: number }>();
  const changed = new Map<string, Coded>();
  const runs = new Map<string, { run: number; tool: string; text: Coded }[]>();
  const desktop = new Map<string, string[]>();
  const approvals = new Set<string>();

  if (!overlays) {
    return {
      editing,
      reading,
      pathSteps,
      pathRuns,
      pathOrder,
      pathEdges,
      pathTool: null,
      checks,
      tests,
      decisions,
      changed,
      runs,
      desktop,
      approvals,
    };
  }

  for (const e of overlays.editing) {
    editing.set(e.node, {
      tool: e.tool,
      at: e.at,
      ...(e.lines ? { lines: e.lines } : {}),
      ...(e.path ? { path: e.path } : {}),
    });
  }
  for (const r of overlays.reading) {
    reading.set(r.node, { tool: r.tool, at: r.at, ...(r.path ? { path: r.path } : {}) });
  }
  for (const c of overlays.checks) checks.set(c.node, { state: c.state, text: c.text });
  for (const { node, files, since } of overlays.tests ?? []) tests.set(node, { files, since });
  for (const d of overlays.decisions)
    decisions.set(d.node, { decided: d.decided, assumptions: d.assumptions });
  for (const ch of overlays.changed) changed.set(ch.node, ch.text);
  for (const run of overlays.runs) {
    const list = runs.get(run.node) ?? [];
    list.push({ run: run.run, tool: run.tool, text: run.text });
    runs.set(run.node, list);
  }
  for (const d of overlays.desktop) {
    const list = desktop.get(d.node) ?? [];
    if (!list.includes(d.tool)) list.push(d.tool);
    desktop.set(d.node, list);
  }
  for (const node of overlays.approvals) approvals.add(node);

  if (overlays.path) {
    const nodes = overlays.path.nodes;
    pathRuns = foldPath(nodes);
    for (const run of pathRuns) {
      for (const step of run.steps) {
        const nums = pathSteps.get(step.node) ?? [];
        nums.push(step.number);
        pathSteps.set(step.node, nums);
      }
    }
    for (let i = 0; i < nodes.length; i++) {
      const id = nodes[i]!;
      const order = pathOrder.get(id) ?? [];
      order.push(i + 1);
      pathOrder.set(id, order);
      if (i > 0 && nodes[i - 1] !== id) {
        pathEdges.add(`${nodes[i - 1]}->${id}`);
        pathEdges.add(`${id}->${nodes[i - 1]}`);
      }
    }
  }

  return {
    editing,
    reading,
    pathSteps,
    pathRuns,
    pathOrder,
    pathEdges,
    pathTool: overlays.path?.tool ?? null,
    checks,
    tests,
    decisions,
    changed,
    runs,
    desktop,
    approvals,
  };
}

export function actorClass(tool: string | null | undefined): string {
  switch (tool) {
    case "claude-code":
      return "lm-a-claude";
    case "codex":
      return "lm-a-codex";
    case "cursor":
      return "lm-a-cursor";
    case "person":
      return "lm-a-you";
    case "git":
      return "lm-a-git";
    default:
      return "lm-a-claude";
  }
}

export function actorLetter(tool: string | null | undefined): string {
  switch (tool) {
    case "claude-code":
      return "C";
    case "codex":
      return "X";
    case "cursor":
      return "U";
    case "person":
      return "Y";
    case "git":
      return "G";
    default:
      return "A";
  }
}

export function localizedTool(tool: string | null | undefined): string {
  switch (tool) {
    case "claude-code":
      return t("map.tool.claudeCode");
    case "codex":
      return t("map.tool.codex");
    case "cursor":
      return t("map.tool.cursor");
    case "person":
      return t("map.tool.person");
    case "git":
      return t("map.tool.git");
    default:
      return tool || t("map.tool.other");
  }
}

export function localizedKind(level: string): string {
  switch (level) {
    case "cluster":
      return t("map.kind.cluster");
    case "folder":
      return t("map.kind.folder");
    case "module":
      return t("map.kind.module");
    case "file":
      return t("map.kind.file");
    case "tests":
      return t("map.kind.tests");
    case "other":
      return t("map.kind.other");
    case "external":
      return t("map.kind.external");
    case "asset":
      return t("map.kind.asset");
    default:
      return level;
  }
}

/** The activity windows of the map toolbar (section 12.8). */
export type ActivityWindow = "hour" | "today" | "day" | "week";

const DAY_MS = 86_400_000;

/**
 * When the toolbar's activity window starts, as the extension cuts the map's overlays
 * (`activityCutoff` of extension/src/mapView.ts; mapView.test.ts holds the two together): the last
 * hour, today since midnight on the person's clock, the last 24 hours, the last 7 days.
 */
export function activityStart(activity: ActivityWindow, now: number): number {
  switch (activity) {
    case "hour":
      return now - 3_600_000;
    case "today":
      // By the calendar, not by 24 hours: a day the clocks change on has 23 or 25.
      return new Date(now).setHours(0, 0, 0, 0);
    case "day":
      return now - DAY_MS;
    case "week":
      return now - 7 * DAY_MS;
  }
}

/**
 * The changes of a box within the toolbar's activity window (G8-DESIGN-5 N5-P2-32): the host sends
 * those of the last 7 days, and the side panel said `No change recorded here in the last 7 days`
 * beside `Activity: last hour`. A file keeps the edits made in the window, its line counts theirs;
 * a file whose edits all came before drops out. A change without recorded edits has no time to cut
 * by and stays.
 */
export function changesInWindow(
  changes: readonly ChangeFile[],
  activity: ActivityWindow,
  now: number,
): ChangeFile[] {
  const start = activityStart(activity, now);
  const out: ChangeFile[] = [];
  for (const change of changes) {
    if (change.edits.length === 0) {
      out.push(change);
      continue;
    }
    const edits = change.edits.filter((e) => e.at >= start);
    if (edits.length === 0) continue;
    if (edits.length === change.edits.length) out.push(change);
    else
      out.push({
        ...change,
        edits,
        added: edits.reduce((sum, e) => sum + e.added, 0),
        removed: edits.reduce((sum, e) => sum + e.removed, 0),
      });
  }
  return out;
}

/**
 * How long ago the index read the files, as the toolbar writes it (section 12.5): `just now` within
 * 10 s, then whole seconds, minutes and hours. Tenths of a second (`read 2.7 s ago`) ticked in the
 * toolbar while the session window's map said `read 1 min ago` (G8-DESIGN-5 N5-P2-10).
 */
export function formatReadAge(readAt: number, now: number): string {
  if (!readAt) return t("map.age.justNow");
  const diffMs = Math.max(0, now - readAt);
  if (diffMs < 10_000) return t("map.age.justNow");
  const secs = Math.floor(diffMs / 1000);
  if (secs < 60) return t("map.age.seconds", { count: secs });
  const mins = Math.floor(secs / 60);
  if (mins < 60) return t("map.age.minutes", { count: mins });
  const hours = Math.floor(mins / 60);
  return t("map.age.hours", { count: hours });
}

/** A no-break space, and the narrow one some languages write inside a time. */
const NBSP = String.fromCharCode(0xa0);
const NARROW_NBSP = String.fromCharCode(0x202f);

/**
 * `text` with each of `times` (Unix milliseconds, as a `{time, time}` writes them) kept on one
 * line: the spaces inside the written time become no-break spaces, so a line that wraps moves the
 * whole time (G8-DESIGN-2 P2-8: a node read "6:29 / AM", in Korean "(오전 / 6:29)").
 */
export function keepTimesWhole(text: string, times: readonly unknown[]): string {
  let out = text;
  for (const at of times) {
    if (typeof at !== "number") continue;
    const shown = formatDate(at, { timeStyle: "short" });
    const whole = shown.split(" ").join(NBSP).split(NARROW_NBSP).join(NBSP);
    if (whole !== shown) out = out.split(shown).join(whole);
  }
  return out;
}

/** A host sentence in the person's language, with the time it names kept on one line. */
export function tcWhole(coded: Coded): string {
  return keepTimesWhole(tc(coded), [coded.args?.time]);
}

export function shortName(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/\/+$/, "");
  const at = clean.lastIndexOf("/");
  return at >= 0 ? clean.slice(at + 1) : clean;
}
