// Wire types of the code-flow index and the Project Map (docs/extension.md sections 12 and 22).
// Field names are those of the Rust structs of host/src/flow. Coordinator-owned: change only
// together with the contract.
import type { ChangeFile, ChangeScope } from "./changes.ts";
import type { Coded, Decision, Episode } from "./journal.ts";
import type { Step } from "./session.ts";

export type FlowLevel = "cluster" | "folder" | "module" | "file";

export interface FlowNode {
  id: string;
  level: "cluster" | "folder" | "module" | "file" | "tests" | "other" | "external" | "asset";
  path: string;
  name: string;
  language: "ts" | "js" | "python" | "rust" | "go" | "mixed" | null;
  entry: string | null;
  face: string | null;
  files: number;
  modules: number;
  lines: number;
  unresolved: number;
  /**
   * No arrow leads here from an entry point, but an import LEMON could not draw may. Absent when
   * that is not so, and from an older host.
   */
  maybeReached?: boolean;
  parent: string | null;
  openable: boolean;
  open: boolean;
  tests: { path: string; result: "passed" | "failed" | "not-run" }[] | null;
}

export interface FlowEdge {
  from: string;
  to: string;
  kinds: ("import" | "require" | "export" | "dynamic" | "use" | "mod" | "go")[];
  count: number;
  typeOnly: boolean;
  cfg: boolean;
}

/** A cluster of a large workspace (section 12.6). */
export interface FlowCluster {
  node: string;
  files: number;
  modules: number;
  opened: Coded | null;
}

/** A file a `package.json` names as its entry whose source LEMON did not find (section 12.4). */
export interface UnplacedEntry {
  /** The path of the `package.json`. */
  manifest: string;
  /** The file as it is written there, without `./`. */
  file: string;
  /** The file is there, in no language the map draws. Absent when no source was found. */
  exists?: boolean;
}

/** The result of `flow.graph` (section 22.1). */
export interface FlowGraph {
  revision: number;
  level: FlowLevel;
  nodes: FlowNode[];
  edges: FlowEdge[];
  entries: string[];
  /** The entry points LEMON found no source for. Absent when there are none, and from an older host. */
  unplacedEntries?: UnplacedEntry[];
  layers: { [node: string]: number };
  clusters: FlowCluster[];
  /**
   * The paths of the files that are no source (README.md, package.json), 50 000 at most. Only for a
   * request that asks for them, and absent from an older host.
   */
  others?: string[];
  excluded: { patterns: string[]; files: number };
  /**
   * The files of the index, source files and other files: what the boxes add up to at every level,
   * whatever is open. Absent from an older host.
   */
  totalFiles?: number;
  /** The modules of the index, at every level as many as `module` draws. Absent from an older host. */
  totalModules?: number;
  /** How many source files the folder has, when the graph holds only the first 50 000 of them. */
  totalSources?: number;
  indexing: { done: number; total: number } | null;
  read: number;
  /** What the boxes say about checks. Absent while there are none yet, and from an older host. */
  checks?: FlowChecks;
}

/** What the boxes of a graph say about checks (section 12.7), as the host decided it by the files. */
export interface FlowChecks {
  /** The journal's `seq` it was decided at: what the journal took after that is not in it. */
  seq: number;
  /** `at`: the time of the newest check that counts for the node; `check`: the event that says it. */
  nodes: {
    node: string;
    state: "passed" | "failed" | "stale";
    text: Coded;
    at: number;
    check: number;
  }[];
  /**
   * The tests boxes: each test file with the event of its newest `check`, `stale` when it passed and
   * something it stands on changed after that `began`, and `since` when the first such change was.
   */
  tests: {
    node: string;
    files: {
      path: string;
      result: "passed" | "failed" | "stale" | "not-run";
      check: number | null;
      began: number | null;
    }[];
    since: number | null;
  }[];
  /** When a check began, by its event, where that is not the time of the event (section 4.8). */
  began: { [event: string]: number };
}

/** One episode that changed the start of an Impact: who made it and the step of its newest edit. */
export interface ImpactChangedBy {
  /** The episode's ID, one of `FlowImpact.episodes`. */
  episode: number;
  /** The number people read (`#14`). */
  number: number;
  actor: string;
  tool: string;
  /** When the newest edit of the start's files in this episode happened. */
  at: number;
  step: { kind: string; text: string; textCode: Coded | null; provenance: string } | null;
}

/** What a symbol of an Impact is; only a function (a method is one) is written with `()`. */
export type FlowSymbolKind = "function" | "class" | "interface" | "type" | "value";

/** A decision on the way of a change (section 12.9). */
export interface ImpactDecision {
  id: number;
  number: number;
  key: string;
  value: string;
  status: "decided" | "confirmed" | "assumption";
  actor: string;
  tool: string | null;
  session: number | null;
  /** The number of its episode (`#14`), not its ID. */
  episode: number | null;
}

/** A definition of a file; `kind` is absent when LEMON cannot tell what it is. */
export interface ImpactSymbol {
  path: string;
  symbol: string;
  kind?: FlowSymbolKind;
}

export interface FlowImpact {
  level: "symbol" | "file" | "module";
  /** `kind` is absent without a symbol, when LEMON cannot tell what it is, and from an older host. */
  start: { path: string; symbol: string | null; kind?: FlowSymbolKind };
  /** The other symbols the walk starts at together with `start`; absent when it starts at one. */
  alsoStarts?: ImpactSymbol[];
  chain: {
    path: string;
    symbol: string | null;
    kind?: FlowSymbolKind;
    how: Coded;
    entry: boolean;
  }[];
  files: { path: string; distance: number }[];
  modules: { node: string; distance: number }[];
  tests: { path: string; covers: Coded; result: Coded }[];
  decisions: number[];
  /** What each of `decisions` says and who made it, in the same order; absent from an older host. */
  decisionDetails?: ImpactDecision[];
  episodes: number[];
  /** Who made each of `episodes`, in the same order; absent from a host that does not say. */
  changedBy?: ImpactChangedBy[];
  entries: string[];
  commands: {
    name: string;
    entry: string;
    framework: "commander" | "yargs" | "argparse" | "clap" | "cobra";
  }[];
  inferences: Coded[];
  run: string[];
  notReached: string[];
  /**
   * Files the change may reach only through an import LEMON could not draw, those that hold such an
   * import first; `notReached` leaves them out. Absent when there are none, and from an older host.
   */
  maybe?: string[];
  /** As in `FlowGraph`: with it, what was not found was not found in the files LEMON read. */
  totalSources?: number;
  depth: number;
  /**
   * The definitions the change touched, in the order of the files asked for and of their lines, 100
   * at most: what the Symbol level starts at without a name. Absent from an older host and in
   * `flow.node`.
   */
  changedSymbols?: ImpactSymbol[];
  /** How many there are, when `changedSymbols` does not list them all. */
  changedTotal?: number;
  /** None of the files asked for holds a definition LEMON reads. */
  noDefinitions?: boolean;
}

/** What an agent does at a node now (section 12.8, the side panel). */
export interface FlowNodeOverlay {
  kind: "editing" | "reading" | "check" | "run" | "desktop" | "approval";
  tool: string | null;
  session: number | null;
  episode: number | null;
  text: Coded;
  at: number | null;
}

/** The result of `flow.node`: the side panel of a node (section 12.8). */
export interface FlowNodeResult {
  node: FlowNode;
  imports: string[];
  importers: string[];
  files: string[];
  overlays: FlowNodeOverlay[];
  changes: ChangeFile[];
  impact: FlowImpact | null;
  /** As in `FlowGraph`: with it, what was not found was not found in the files LEMON read. */
  totalSources?: number;
  why: {
    episodes: Episode[];
    steps: Step[];
    decisions: Decision[];
  };
}

/** A name of the file `to` that the file `from` uses, such as a function it calls. */
export interface FlowUse {
  from: string;
  to: string;
  symbol: string;
  /** Null when LEMON cannot tell what it is. */
  kind: FlowSymbolKind | null;
  /**
   * With a `scope` only: it is a use between changed code. A line the scope wrote has the name, and
   * the scope changed what it names.
   */
  changed?: boolean;
}

/** Params and results of the flow methods (section 22.1). */
export interface FlowMethods {
  /**
   * What the files of `paths` take from other files of the project and other files from them, by name.
   * A name counts for the file that defines it, not for one that only passes it on. Files with tests
   * are left out.
   */
  "flow.uses": {
    params: { workspace: string; folder?: string; paths: string[]; scope?: ChangeScope };
    result: { revision: number; uses: FlowUse[] };
  };
  "flow.graph": {
    params: {
      workspace: string;
      /** The opened folder: the workspace root or a git worktree of it (section 12.5). */
      folder?: string;
      level: FlowLevel;
      open?: string[];
      external?: boolean;
      typeOnly?: boolean;
      /** Names the files that are no source in `others` too. */
      others?: boolean;
      activity?: "hour" | "today" | "day" | "week";
      /** The start of the person's day, Unix ms, for `activity: "today"`; else the host's midnight. */
      today?: number;
    };
    result: FlowGraph;
  };
  "flow.node": {
    params: { workspace: string; folder?: string; node: string; today?: number };
    result: FlowNodeResult;
  };
  "flow.find": {
    params: { workspace: string; folder?: string; query: string; limit?: number };
    result: {
      matches: { node: string; path: string; symbol: string | null; line: number | null }[];
    };
  };
  "flow.refresh": {
    params: { workspace: string; folder?: string };
    result: { revision: number; changed: number; ms: number };
  };
  "flow.status": {
    params: { workspace: string; folder?: string };
    result: {
      revision: number;
      /** The source files. */
      files: number;
      /** With the other files, as in `flow.graph`. Absent from an older host. */
      totalFiles?: number;
      generated: number;
      indexing: { done: number; total: number } | null;
    };
  };
  "flow.impact": {
    params: {
      workspace: string;
      folder?: string;
      paths: string[];
      symbols?: string[];
      level?: "symbol" | "file" | "module";
      depth?: number;
      /** Whose change it is; without it the newest episode's that changed the files. */
      scope?: ChangeScope;
    };
    result: FlowImpact;
  };
}

export type FlowMethod = keyof FlowMethods;
