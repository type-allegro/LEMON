// What the boxes of a map say about checks (docs/extension.md section 12.7): the one place that
// decides it, for the check mark of a node, the tests box of the Project Map and the one of the mini
// map, so that no two of them contradict each other in one picture. The host decides the same by the
// files (`live::checks` of host/src/flow/live.rs) and sends it with the graph: its answer stands
// here, and what the journal took since is added to it by the boxes and the arrows between them.
// Pure: no VS Code, no host.
import type { FlowChecks, FlowGraph, FlowNode } from "./shared/flow";
import type { MapOverlays, TestFileResult } from "./shared/messages";

/** A check that ended, of the checkout the map draws. */
export interface CheckRun {
  id: number;
  seq: number;
  /** The time of its event: when it started or when it ended, `beganAt` knows which. */
  at: number;
  began: number;
  session: number;
  /** The person ran it: it tries the files as they are, whoever edited them. */
  person?: boolean;
  subagent: string | undefined;
  failed: boolean;
  /** No channel told its result: it is neither a pass nor a failure, and an older result stands. */
  untold?: boolean;
  command: string;
  output: string;
}

/** An edit of a file of that checkout, with the node that owns the file. */
export interface FileChange {
  id: number;
  seq: number;
  at: number;
  session: number;
  subagent: string | undefined;
  node: string;
  /** The command that made it, when a scan found it. */
  via: number | undefined;
}

export interface CheckInputs {
  graph: FlowGraph;
  runs: readonly CheckRun[];
  changes: readonly FileChange[];
  /** The start of the activity window: a node with no check since then says nothing. */
  from: number;
  names: FileNames;
}

type Moment = { at: number; id: number };
/** By time: an event that changes later gets a newer `seq`, and what it says is as old as before. */
const byTime = (a: Moment, b: Moment) => a.at - b.at || a.id - b.id;

/**
 * When a command began, as the host said it with the graph. For what came since: its event has the
 * time of the first report of it (section 4.8), of its start when a stream or a transcript told it
 * first, and of its end when a hook did. An event that nothing changed since it was stored was
 * reported at its end; of another one, the origin of its session says how its commands are reported.
 */
export function beganAt(
  event: { id: number; seq: number; at: number; detail: { durationMs: number | null } },
  origin: string | undefined,
  told?: Pick<FlowChecks, "seq" | "began">,
): number {
  if (told && event.seq <= told.seq) return told.began[event.id] ?? event.at;
  const { durationMs } = event.detail;
  const fromStart = event.id !== event.seq && (origin === "driven" || origin === "transcript");
  return fromStart || durationMs === null || durationMs < 0 ? event.at : event.at - durationMs;
}

/** A path with `/`, without `./` before it and `/` after it. */
export function normalizePath(path: string): string {
  return path.replace(/\\+/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** The colors of a terminal. */
// eslint-disable-next-line no-control-regex
const COLORS = /\u001b\[[0-9;]*[A-Za-z]/g;
/** What stands around a path in a text: blanks, quotes, `:line`. */
const BORDER = /[\s"'`:,;|=<>]+/;
/** Brackets stand around a path too (`(src/a.ts`), and in one (`app/[id]/page.tsx`). */
const BRACKET = /[()[\]{}]+/;
const EXTENSION = /[^/]\.[A-Za-z][A-Za-z0-9]*$/;
/** Folders of code that is not of the checkout, also where they lie in it. */
const FOREIGN = /(^|\/)(node_modules|site-packages)\//;

/** A word that can name a file, and the words between its brackets, for when it does not. */
type Word = readonly [whole: string, ...parts: string[]];

const clean = (word: string) => normalizePath(word).replace(/[.!?]+$/, "");

/** The text without the colors of a terminal, and a file's address as its path. */
const plain = (text: string) => text.replace(COLORS, "").replace(/file:\/\//g, "");

/** The words of a text that can name a file, by its name with the extension. */
function wordsOf(text: string): Word[] {
  const words: Word[] = [];
  for (const raw of plain(text).split(BORDER)) {
    if (!raw.includes(".")) continue;
    const parts = raw
      .split(BRACKET)
      .map(clean)
      .filter((part) => EXTENSION.test(part));
    const whole = clean(raw);
    if (parts.length > 0 || EXTENSION.test(whole)) words.push([whole, ...parts]);
  }
  return words;
}

/** A test file by the patterns of section 12.9, as `is_test` of host/src/flow/files.rs has them. */
function isTest(path: string): boolean {
  if (/(^|\/)(__tests__|tests?)\//.test(path)) return true;
  const name = nameOf(path);
  return /.\.(test|spec)\../.test(name) || /^test_.*\.py$|_test\.(py|go)$/.test(name);
}

/** Whether a check runs tests: of the commands of section 5.4, those that do. */
const RUNS_TESTS =
  /\b(npm( run)?|pnpm|yarn|cargo|go|dotnet|mvn|gradlew?|make) test|npx (vitest|jest)|pytest|node --test|node scripts\/verify\.mjs/;

/** Whether a line says that something failed, in other words than the name of a test file. */
function saysFailed(line: string): boolean {
  const rest = line.split(/[\s"'()[\]:,]+/).filter((word) => !isTest(word));
  return /fail|error|not ok|✖|✗/.test(rest.join(" ").toLowerCase());
}

/** The words of a line that name a file and a line in it (`test/a.test.js:6:1`). */
function placesOf(line: string): Word[] {
  return line.split(/[\s"'`,;|=<>()]+/).flatMap((raw) => {
    const [, file] = /^(.+):\d+$/.exec(raw.replace(/:+$/, "")) ?? [];
    return file === undefined ? [] : wordsOf(file);
  });
}

/**
 * Whether a line is the command of a script, as npm and pnpm (`> node --test test/a.test.js`) and yarn
 * (`$ vitest run`) print it before they run it. `> 12 | expect(…)` is a line of a report.
 */
const isScript = (line: string) => /^\s*[>$] \s*(?!\d)\S/.test(line);

/** What the text of a run says. */
interface Said {
  command: Word[];
  output: Word[];
  /** Its command runs tests, and names one it runs alone. */
  tests: boolean;
  specific: boolean;
  /**
   * The lines of a failed run that name test files: whether they say a failure or are the script npm
   * prints, and the files they name with a line.
   */
  lines: { words: Word[]; failed: boolean; script: boolean; places: Word[] }[];
}

const isTestWord = (word: Word) => word.some((part) => isTest(part) && !part.includes("*"));

function read({ command, output, failed }: CheckRun): Said {
  const tests = RUNS_TESTS.test(command);
  const lines =
    tests && failed
      ? plain(output)
          .split("\n")
          .map((line) => ({
            words: wordsOf(line).filter(isTestWord),
            failed: saysFailed(line),
            script: isScript(line),
            places: placesOf(line).filter(isTestWord),
          }))
          .filter((line) => line.words.length > 0)
      : [];
  return {
    command: wordsOf(command),
    output: wordsOf(output),
    tests,
    specific: command.split(/\s+/).some((word) => isTest(word.replace(/^["']+|["']+$/g, ""))),
    lines,
  };
}

/** What a graph alone says of names and imports; a graph never changes once it is read. */
interface GraphIndex {
  /** The nodes that say something about checks. */
  marked: FlowNode[];
  testBoxes: FlowNode[];
  /** The files the graph names, and the closed modules by their folder. */
  files: Map<string, string>;
  modules: Map<string, string>;
  /** The closed folders and clusters, the deepest first. */
  containers: FlowNode[];
  /** The number of each node in the two lists of lines, which are walked by number. */
  numbers: Map<string, number>;
  imports: number[][];
  importers: number[][];
}

const indexes = new WeakMap<FlowGraph, GraphIndex>();

function add<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function indexOf(graph: FlowGraph): GraphIndex {
  const known = indexes.get(graph);
  if (known) return known;
  const index: GraphIndex = {
    marked: [],
    testBoxes: [],
    files: new Map(),
    modules: new Map(),
    containers: [],
    numbers: new Map(),
    imports: [],
    importers: [],
  };
  const numberOf = (node: string): number => {
    let number = index.numbers.get(node);
    if (number === undefined) {
      number = index.numbers.size;
      index.numbers.set(node, number);
      index.imports.push([]);
      index.importers.push([]);
    }
    return number;
  };
  for (const n of graph.nodes) {
    if (n.open || n.level !== "tests") continue;
    index.testBoxes.push(n);
    for (const test of n.tests ?? []) index.files.set(normalizePath(test.path), n.id);
  }
  for (const n of graph.nodes) {
    if (n.open || n.level === "tests") continue;
    if (n.level === "other" || n.level === "external") continue;
    index.marked.push(n);
    if (n.level === "file" || n.level === "asset") index.files.set(normalizePath(n.path), n.id);
    else if (n.level === "module") index.modules.set(n.path, n.id);
    else if (n.path !== "") index.containers.push(n);
  }
  index.containers.sort((a, b) => b.path.length - a.path.length);
  for (const edge of graph.edges) {
    const [from, to] = [numberOf(edge.from), numberOf(edge.to)];
    index.imports[from]!.push(to);
    index.importers[to]!.push(from);
  }
  indexes.set(graph, index);
  return index;
}

/** The node that owns a file, where the graph names the file or a module its folder. */
export function ownerOf(graph: FlowGraph, path: string): string | undefined {
  const { files, modules } = indexOf(graph);
  return files.get(path) ?? modules.get(folderOf(path));
}

/**
 * The files a text names, as whole words at the borders of a path: a file by its path from the top
 * of the checkout or of its package, or by its name with the extension. The name of a folder alone
 * names nothing (`assertion` is no `src/io`), and neither does a name that several files have.
 */
export class FileNames {
  private readonly index: GraphIndex;
  /** The files LEMON knows by path: those the graph draws and those the journal names. */
  private readonly byName = new Map<string, string[]>();
  private readonly known: Map<string, string>;
  /** The node of each word looked up: the output of one check after the other says the same. */
  private readonly looked = new Map<string, string | null>();

  /**
   * `files` are the paths the journal names, with the node of each. `top` is the folder of the
   * checkout: a path from the root of the disk names a file only below it.
   */
  constructor(
    graph: FlowGraph,
    files: ReadonlyMap<string, string>,
    private readonly top = "",
  ) {
    this.index = indexOf(graph);
    this.known = new Map([...files, ...this.index.files]);
    for (const path of this.known.keys()) add(this.byName, nameOf(path), path);
    this.top = normalizePath(top);
  }

  /** The path a word has from the top of the checkout, or as much of it as it says; else null. */
  private inCheckout(word: string): string | null {
    let path = word;
    if (/^(\/|[A-Za-z]:\/)/.test(word)) {
      const windows = /^[A-Za-z]:/.test(this.top);
      // A drive letter is a border of its own (`C:/repo/a.ts` reads as `/repo/a.ts`).
      const top = windows ? this.top.slice(2).toLowerCase() : this.top;
      const below = (windows ? word.toLowerCase() : word).startsWith(`${top}/`);
      if (this.top !== "" && below) path = word.slice(top.length + 1);
      // A root of its own that a tool gives the checkout: `/src/a.ts`.
      else if (this.known.has(word.slice(1))) path = word.slice(1);
      else return null;
    }
    path = path.replace(/^(\.\.?\/)+/, "");
    return FOREIGN.test(path) ? null : path;
  }

  /** The known files a word can mean: the one with that path, else those whose path ends with it. */
  filesOf(word: Word): string[] {
    for (const said of word) {
      const path = this.inCheckout(said);
      if (path === null || !EXTENSION.test(path)) continue;
      if (this.known.has(path)) return [path];
      const ending = (this.byName.get(nameOf(path)) ?? []).filter((p) => p.endsWith(`/${path}`));
      if (ending.length > 0) return ending;
    }
    return [];
  }

  /** The node of the file a word names, when it can be the file of one node alone. */
  nodeOf(word: Word): string | null {
    const key = word.join(" ");
    let node = this.looked.get(key);
    if (node === undefined) this.looked.set(key, (node = this.look(word)));
    return node;
  }

  private look(word: Word): string | null {
    const files = this.filesOf(word);
    if (files.length > 0) return only(files.map((path) => this.known.get(path)!));
    for (const said of word) {
      const path = this.inCheckout(said);
      if (path === null || !path.includes("/") || !EXTENSION.test(path)) continue;
      const folder = folderOf(path);
      const module = this.index.modules.get(folder);
      if (module) return module;
      const container = this.index.containers.find((n) => path.startsWith(`${n.path}/`));
      if (container) return container.id;
      // A path from the top of a package: the one module whose path ends with its folder.
      const ends = [...this.index.modules].filter(([p]) => p.endsWith(`/${folder}`));
      if (ends.length > 0) return only(ends.map(([, id]) => id));
    }
    return null;
  }

  /** The nodes whose files a text names. */
  nodesOf(text: string): Set<string> {
    const nodes = new Set<string>();
    for (const word of wordsOf(text)) {
      const node = this.nodeOf(word);
      if (node) nodes.add(node);
    }
    return nodes;
  }
}

function only<T>(values: readonly T[]): T | null {
  return new Set(values).size === 1 ? values[0]! : null;
}

/** The command as one run of it compares with another: without what only passes its output on. */
function sameCommand(command: string): string {
  return command
    .replace(/(?<!\|)\|(?!\|)[^&;]*$/, "")
    .replace(/\s+\d?>(&\d|\s*\S+)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Walks from nodes along the lines of `next`; each node gets the value of the first of `sources`
 * that reaches it, so the sources go in the order that counts.
 */
function spread(
  sources: readonly (readonly [node: string, value: number])[],
  { numbers }: GraphIndex,
  next: readonly (readonly number[])[],
): (node: string) => number | undefined {
  const reached = new Float64Array(numbers.size).fill(NaN);
  /** The sources without a line: nothing leads from them. */
  const alone = new Map<string, number>();
  for (const [source, value] of sources) {
    const start = numbers.get(source);
    if (start === undefined) {
      if (!alone.has(source)) alone.set(source, value);
      continue;
    }
    if (!Number.isNaN(reached[start]!)) continue;
    reached[start] = value;
    const open = [start];
    for (let node = open.pop(); node !== undefined; node = open.pop()) {
      for (const to of next[node]!) {
        if (!Number.isNaN(reached[to]!)) continue;
        reached[to] = value;
        open.push(to);
      }
    }
  }
  return (node) => {
    const number = numbers.get(node);
    if (number === undefined) return alone.get(node);
    const value = reached[number]!;
    return Number.isNaN(value) ? undefined : value;
  };
}

/** Computes what every node and every tests box of the graph says about checks. */
export function checkMarks(input: CheckInputs): Pick<MapOverlays, "checks" | "tests"> {
  const { graph, names } = input;
  const index = indexOf(graph);
  const all = [...input.runs].sort((a, b) => byTime(b, a));
  const runs = all.filter((run) => !run.untold);
  const changes = [...input.changes].sort(byTime);

  // What the journal took since the host decided; without its answer, everything.
  const host = graph.checks;
  const news = <T extends { seq: number }>(list: readonly T[]) =>
    host ? list.filter((item) => item.seq > host.seq) : list;
  const [newRuns, newChanges] = [news(runs), news(changes)];
  const shown = (host?.nodes ?? []).filter((mark) => mark.at >= input.from);
  if (host && newRuns.length === 0 && newChanges.length === 0)
    return {
      checks: shown.map(({ node, state, text }) => ({ node, state, text })),
      tests: host.tests,
    };
  const said = new Map(all.map((run) => [run, read(run)]));

  /**
   * Whether a change came after a run began. An agent does one thing after the other, so what the
   * run's own agent changed before the run was reported came before the run; and what the run itself
   * wrote (a snapshot, a generated file) it wrote for its own tests.
   */
  const after = (change: FileChange, run: CheckRun) => {
    if (change.via === run.id) return false;
    // A check that waited for its approval began after the time of its event.
    if (byTime(change, { id: run.id, at: Math.max(run.at, run.began) }) > 0) return true;
    const own = change.session === run.session && change.subagent === run.subagent;
    return !own && change.at > run.began;
  };
  /** When one of `list` that a node stands on first changed after a run: one walk for each run. */
  const afterRun = (list: readonly FileChange[]) => {
    const walks = new Map<number, (node: string) => number | undefined>();
    return (node: string, run: CheckRun): number | undefined => {
      let times = walks.get(run.id);
      if (!times) {
        const later = list.filter((change) => after(change, run));
        times = spread(
          later.map((change) => [change.node, change.at] as const),
          index,
          index.importers,
        );
        walks.set(run.id, times);
      }
      return times(node);
    };
  };
  const since = afterRun(changes);

  /** The run of a result that only the host knows: it ended before the events held here. */
  const unseen: CheckRun = {
    ...{ id: -1, seq: -1, at: input.from, began: input.from, session: -1, subagent: undefined },
    ...{ failed: false, command: "", output: "" },
  };
  /** The nodes that something changed for since the host decided. */
  const touched = spread(
    newChanges.map((change) => [change.node, change.at] as const),
    index,
    index.importers,
  );
  /** Since the host decided, when something a node stands on first changed after a run. */
  const changedNow = afterRun(newChanges);
  const held = new Map(all.map((run) => [run.id, run]));
  /** The run of a result of the host; of one that is not held here, what the host says of it. */
  const runOf = (id: number, began: number): CheckRun =>
    held.get(id) ?? { ...unseen, id, at: began, began };

  // The tests boxes: the newest run that says something of each test file. The result the host has
  // stands where no run since then says one. That of an older host is as old as the graph, and
  // speaks where no such run is held here any more.
  const told = new Map(
    (host?.tests ?? []).flatMap((box) => box.files.map((file) => [file.path, file] as const)),
  );
  const testRuns = news(all)
    .filter((run) => said.get(run)!.tests)
    .map((run) => {
      const { command, output, specific, lines } = said.get(run)!;
      const named = (words: readonly Word[]) => new Set(words.flatMap((w) => names.filesOf(w)));
      // Those on a line that says so or, where no line with a file does, those whose place it
      // prints: `test at test/a.test.js:6:1` of Node, `panicked at tests/a.rs:3:5`.
      const failing = lines.filter((line) => line.failed).flatMap((line) => line.words);
      const blamed = named(failing.length > 0 ? failing : lines.flatMap((line) => line.places));
      const given = [...command, ...lines.flatMap((line) => (line.script ? line.words : []))];
      return {
        run,
        specific,
        command: named(command),
        output: named(output),
        names: run.failed && lines.length > 0,
        blames: failing.length > 0 || blamed.size > 0,
        blamed,
        own: [...named(given)].some((path) => blamed.has(path)),
      };
    });
  const resultOf = (
    path: string,
    known: TestFileResult,
  ): { run: CheckRun; failed: boolean } | TestFileResult => {
    let untold = false;
    for (const t of testRuns) {
      const { run } = t;
      const named = t.command.has(path) || t.output.has(path);
      if (!named && (t.specific || (run.failed && t.names))) continue;
      if (run.untold) {
        untold = true;
        continue;
      }
      // A run that was given files by name fails all of them, unless it blames one of these.
      const spared = t.blames && !t.blamed.has(path) && (t.own || !t.command.has(path));
      return { run, failed: run.failed && !spared };
    }
    // An older host counts a run nobody told the result of as passed.
    return untold && !host && known === "passed" ? "not-run" : known;
  };
  const tests: NonNullable<MapOverlays["tests"]> = [];
  /** The boxes with a failed file, and those whose files all passed, with their oldest run. */
  const failing: [string, number][] = [];
  const passed: [string, CheckRun][] = [];
  /** The boxes that say something else than the host did. */
  const moved: [string, number][] = [];
  for (const box of index.testBoxes) {
    if (!box.tests || box.tests.length === 0) continue;
    const before = host?.tests.find((known) => known.node === box.id);
    let changed = Infinity;
    let oldest: CheckRun | null = null;
    const files = box.tests.map(({ path, result: known }) => {
      const sent = told.get(path);
      const found = resultOf(normalizePath(path), sent?.result ?? known);
      const newer = typeof found === "string" ? null : found.run;
      const of = sent && sent.check !== null ? runOf(sent.check, sent.began!) : null;
      // The answer of the host stands unless a run that came after its own speaks for the file.
      const stands = sent !== undefined && (!newer || (of !== null && byTime(newer, of) < 0));
      const run = stands ? of : (newer ?? unseen);
      let result = stands
        ? sent.result
        : typeof found === "string"
          ? found
          : found.failed
            ? "failed"
            : "passed";
      if (stands && result === "stale") changed = Math.min(changed, before!.since!);
      if (result === "passed" && run) {
        const at = (stands ? changedNow : since)(box.id, run);
        if (at !== undefined) result = "stale";
        changed = Math.min(changed, at ?? Infinity);
        if (!oldest || byTime(run, oldest) < 0) oldest = run;
      }
      return { path, result };
    });
    tests.push({ node: box.id, files, since: changed === Infinity ? null : changed });
    if (files.some((file) => file.result === "failed")) failing.push([box.id, 0]);
    if (files.every((file) => file.result === "passed")) passed.push([box.id, oldest!]);
    if (files.some((file) => told.get(file.path)?.result !== file.result)) moved.push([box.id, 0]);
  }
  // What the tests of each kind of box reach; of several that pass, the oldest run counts.
  const underRed = spread(failing, index, index.imports);
  passed.sort(([, a], [, b]) => byTime(a, b));
  const underPassed = spread(
    passed.map(([node], at) => [node, at] as const),
    index,
    index.imports,
  );
  const underMoved = spread(moved, index, index.imports);

  // The checks that count for each node, the newest first.
  const firstEdits = new Map<number, Map<string, Moment>>();
  /** The first edit of each node by anybody. */
  const firstOfAll = new Map<string, Moment>();
  for (const change of changes) {
    const first = firstEdits.get(change.session) ?? new Map<string, Moment>();
    firstEdits.set(change.session, first);
    for (const edits of [first, firstOfAll]) {
      const known = edits.get(change.node);
      if (!known || byTime(change, known) < 0) edits.set(change.node, change);
    }
  }
  const counted = new Map<string, CheckRun[]>();
  /** The newest run of each command. */
  const newestOf = new Map<string, CheckRun>();
  for (const run of runs) {
    const command = sameCommand(run.command);
    if (!newestOf.has(command)) newestOf.set(command, run);
    const nodes = new Set<string>();
    if (run.person) {
      for (const [node, first] of firstOfAll) if (first.at < run.began) nodes.add(node);
    } else {
      for (const [node, first] of firstEdits.get(run.session) ?? [])
        if (byTime(first, run) < 0) nodes.add(node);
    }
    const { command: words, output } = said.get(run)!;
    for (const word of [...words, ...output]) {
      const node = names.nodeOf(word);
      if (node) nodes.add(node);
    }
    for (const node of nodes) add(counted, node, run);
  }

  /** The newest run of the command of a run. */
  const latestOf = (run: CheckRun) => newestOf.get(sameCommand(run.command))!;
  const markOf = (node: string, relevant: readonly CheckRun[]): Mark | null => {
    // The newest one that says something: a command that failed says so until it passes again, and
    // only one that runs tests can say that they pass.
    const first = relevant.findIndex(
      (run) => (run.failed && latestOf(run).failed) || said.get(run)!.tests,
    );
    const telling = relevant[Math.max(0, first)]!;
    const latest = latestOf(telling);
    // A newer pass of the command that failed counts for the node like the failure did.
    const newest = telling.failed && !latest.failed ? latest : telling;
    const failure = newest.failed ? newest : latest.failed ? latest : null;
    // All tests of a box that reaches the node passed, and nothing they stand on changed since.
    const red = underRed(node) !== undefined;
    const pass = red ? undefined : underPassed(node);
    const changed = since(node, newest);
    if (pass !== undefined && (failure === null || byTime(failure, passed[pass]![1]) < 0))
      return passes(node);
    if (changed !== undefined) return stale(node, changed);
    if (newest.failed) {
      // Each command once, by its newest run, and no failure that something changed after.
      const commands = new Set(relevant.map((run) => latestOf(run)));
      const failures = [...commands].filter((run) => run.failed && since(node, run) === undefined);
      return fails(node, failures.length);
    }
    return first >= 0 && failure === null && !red ? passes(node) : null;
  };
  // The mark the host sent stands for every node that nothing since then concerns.
  const sent = new Map(shown.map((mark) => [mark.node, mark]));
  const again = new Set(newRuns);
  const markNow = (node: string): Mark | null => {
    const relevant = counted.get(node) ?? [];
    const own = () =>
      relevant.length > 0 && relevant[0]!.at >= input.from ? markOf(node, relevant) : null;
    if (!host) return own();
    if (relevant.some((run) => again.has(run) || again.has(latestOf(run)))) return own();
    if (underMoved(node) !== undefined && relevant.length > 0) return own();
    const mark = sent.get(node);
    if (!mark) return touched(node) === undefined ? null : own();
    const { state, text, check } = mark;
    if (state !== "stale") {
      const changed = changedNow(node, runOf(check, host.began[check] ?? mark.at));
      if (changed !== undefined) return stale(node, changed);
    }
    return state === "passed" && underRed(node) !== undefined ? null : { node, state, text };
  };
  const checks = index.marked.flatMap(({ id }) => markNow(id) ?? []);
  return { checks, tests };
}

type Mark = MapOverlays["checks"][number];

const stale = (node: string, time: number): Mark => ({
  node,
  state: "stale",
  text: { code: "flow.overlay.checksStale", args: { time }, text: "Checks stale" },
});

const passes = (node: string): Mark => ({
  node,
  state: "passed",
  text: { code: "flow.overlay.checksPassed", args: {}, text: "Tests pass" },
});

const fails = (node: string, count: number): Mark => ({
  node,
  state: "failed",
  text: {
    code: "flow.overlay.checksFailed",
    args: { count },
    text: count === 1 ? "1 check failed" : `${count} checks failed`,
  },
});
