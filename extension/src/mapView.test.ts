// Unit tests for the sidebar Project Map view and shared overlay/path helpers
// (docs/extension.md sections 6.7, 12.5, 12.7 and 12.8).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const { executeCommand } = vi.hoisted(() => ({ executeCommand: vi.fn(async () => undefined) }));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    commands: { executeCommand },
    window: {
      ...actual.window,
      activeTextEditor: undefined,
      onDidChangeActiveTextEditor: () => ({ dispose() {} }),
    },
    workspace: {
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
  };
});

import * as vscode from "vscode";
import { HostError } from "./client";
import type { Lemon } from "./extension";
import {
  MapView,
  OVERLAY_NOW_MS,
  activityCutoff,
  computeOverlays,
  emptyMapViewState,
  emptyOverlays,
  nextOverlayExpiry,
  nodeForPath,
  parseMapViewMessage,
  patchLines,
  sidebarCaption,
} from "./mapView";
import type { CodeRun } from "./shared/coderun";
import type { FlowGraph, FlowNode } from "./shared/flow";
import type {
  Decision,
  Episode,
  EventDetail,
  JournalEvent,
  Session,
  Workspace,
} from "./shared/journal";
import type { MapOverlays, MapViewState } from "./shared/messages";
import type { Approval } from "./shared/session";
import { activityStart } from "../webview/map/overlays";

const read = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<string, any>;
const manifest = read("package.json");

const NOW = Date.UTC(2030, 0, 15, 10, 45, 0);

function makeNode(overrides: Partial<FlowNode> & { id: string; name: string }): FlowNode {
  return {
    level: "module",
    path: "",
    language: "ts",
    entry: null,
    face: null,
    files: 1,
    modules: 1,
    lines: 40,
    unresolved: 0,
    parent: null,
    openable: true,
    open: false,
    tests: null,
    ...overrides,
  };
}

function makeSession(overrides: Partial<Session> & { id: number }): Session {
  return {
    workspace: "w1",
    actor: "claude-code",
    tool: "claude-code",
    agentSession: null,
    title: "Session",
    model: null,
    tree: "",
    branch: "main",
    state: "running",
    started: NOW - 60_000,
    updated: NOW - 1_000,
    ended: null,
    counts: { episodes: 1, prompts: 1, edits: 1, commands: 0, failures: 0 },
    verification: { state: "none", checks: [] },
    origin: "hook",
    control: "observed",
    process: null,
    run: null,
    usage: null,
    plan: [],
    now: null,
    risk: 0,
    hooksMissing: false,
    episodes: [10],
    host: "local",
    seq: 1,
    ...overrides,
  };
}

/** What the host says a session works on: WHERE, with the lines of its newest edit. */
const at = (path: string, lines?: [number, number]) =>
  ({ where: { path, adds: null, ...(lines ? { lines } : {}) } }) as Session["now"];

function makeEvent(
  overrides: Partial<JournalEvent> & { seq: number; at: number; detail: EventDetail },
): JournalEvent {
  return {
    id: overrides.seq,
    workspace: "w1",
    session: 1,
    episode: 10,
    actor: "claude-code",
    kind: overrides.detail.kind,
    summary: "",
    summaryCode: null,
    files: [],
    call: null,
    confidence: null,
    step: null,
    ...overrides,
  };
}

const SAMPLE_GRAPH: FlowGraph = {
  level: "module",
  revision: 1,
  nodes: [
    makeNode({ id: "m:src/cli/", name: "cli", path: "src/cli", entry: "bin" }),
    makeNode({ id: "m:src/commands/", name: "commands", path: "src/commands" }),
    makeNode({ id: "m:src/budget/", name: "budget", path: "src/budget" }),
    makeNode({
      id: "t:tests",
      name: "tests",
      level: "tests",
      path: "tests",
      openable: false,
      tests: [{ path: "tests/budget.test.ts", result: "not-run" }],
    }),
    makeNode({ id: "o:root", name: "Other files", level: "other", path: "", openable: false }),
  ],
  edges: [],
  entries: ["m:src/cli/"],
  layers: { "m:src/cli/": 0, "m:src/commands/": 1, "m:src/budget/": 2 },
  clusters: [],
  excluded: { patterns: [], files: 0 },
  indexing: null,
  read: NOW,
};

/** Runs `check` with the computer's clock in `zone`. */
function inZone(zone: string, check: () => void) {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone);
    check();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

describe("mapView manifest and state", () => {
  it("is the first view of the LEMON container, a webview", () => {
    expect(manifest.contributes.viewsContainers.activitybar[0].id).toBe("lemon");
    expect(manifest.contributes.views.lemon[0]).toMatchObject({ type: "webview", id: "lemon.map" });
  });

  it("builds a clean empty state and activity cutoffs", () => {
    const state = emptyMapViewState(5);
    expect(state).toMatchObject({ now: 5, workspace: null, graph: null, line: null });
    expect(state.overlays.path).toBeNull();
    expect(activityCutoff("hour", NOW)).toBe(NOW - 3_600_000);
    expect(activityCutoff("day", NOW)).toBe(NOW - 86_400_000);
    expect(activityCutoff("week", NOW)).toBe(NOW - 7 * 86_400_000);
    expect(activityCutoff("today", NOW)).toBe(new Date(NOW).setHours(0, 0, 0, 0));
  });

  // The start of the person's day, not of the UTC day (G8-FIRSTFIX-1): between 00:00 and 09:00 in
  // Seoul the UTC cut showed yesterday's changes as today's, and after 09:00 it lost the morning's.
  it.each<[zone: string, now: string, midnight: string]>([
    ["Asia/Seoul", "2026-12-22T10:00:00+09:00", "2026-12-22T00:00:00+09:00"],
    ["Asia/Seoul", "2026-12-22T00:30:00+09:00", "2026-12-22T00:00:00+09:00"],
    ["America/Los_Angeles", "2026-12-21T20:00:00-08:00", "2026-12-21T00:00:00-08:00"],
    ["Australia/Adelaide", "2026-12-22T03:00:00+10:30", "2026-12-22T00:00:00+10:30"],
    // The clocks change on these days: 23 hours, 25 hours, and a day that starts at 01:00.
    ["Europe/Berlin", "2026-03-29T12:00:00+02:00", "2026-03-29T00:00:00+01:00"],
    ["Europe/Berlin", "2026-10-25T12:00:00+01:00", "2026-10-25T00:00:00+02:00"],
    ["America/Santiago", "2026-09-06T12:00:00-03:00", "2026-09-06T01:00:00-03:00"],
    ["UTC", "2026-12-22T10:00:00Z", "2026-12-22T00:00:00Z"],
  ])("starts today at the person's midnight: %s at %s (G8-FIRSTFIX-1)", (zone, now, midnight) => {
    inZone(zone, () => {
      const at = Date.parse(now);
      expect(new Date(activityCutoff("today", at)).toISOString()).toBe(
        new Date(midnight).toISOString(),
      );
      // The side panel cuts its changes where the overlays are cut (N5-P2-32).
      for (const activity of ["hour", "today", "day", "week"] as const)
        expect(activityStart(activity, at), activity).toBe(activityCutoff(activity, at));
    });
  });
});

describe("nodeForPath", () => {
  it("maps files, tests, modules, clusters, other files, and smaller-folders fallback", () => {
    expect(nodeForPath(SAMPLE_GRAPH, "src/commands/add.ts")).toBe("m:src/commands/");
    expect(nodeForPath(SAMPLE_GRAPH, "./src/budget/calc.ts")).toBe("m:src/budget/");
    expect(nodeForPath(SAMPLE_GRAPH, "tests/budget.test.ts")).toBe("t:tests");
    expect(nodeForPath(SAMPLE_GRAPH, "README.md")).toBe("o:root");
    expect(nodeForPath(SAMPLE_GRAPH, "")).toBeNull();

    const fileGraph: FlowGraph = {
      ...SAMPLE_GRAPH,
      nodes: [
        makeNode({ id: "m:src/commands/", name: "commands", path: "src/commands", open: true }),
        makeNode({
          id: "f:src/commands/add.ts",
          name: "add.ts",
          level: "file",
          path: "src/commands/add.ts",
          parent: "m:src/commands/",
          openable: false,
        }),
        makeNode({ id: "c:packages/web/", name: "web", level: "cluster", path: "packages/web" }),
        makeNode({ id: "c:~smaller/", name: "Smaller folders", level: "cluster", path: "" }),
      ],
    };
    expect(nodeForPath(fileGraph, "src/commands/add.ts")).toBe("f:src/commands/add.ts");
    expect(nodeForPath(fileGraph, "packages/web/src/app.ts")).toBe("c:packages/web/");
    expect(nodeForPath(fileGraph, "scripts/misc.ts")).toBe("c:~smaller/");
  });
});

describe("patchLines", () => {
  it("extracts the first changed line range from a unified diff hunk", () => {
    expect(patchLines("@@ -10,2 +14,5 @@\n+a\n+b")).toEqual([14, 18]);
    expect(patchLines("@@ -1 +42 @@\n+x")).toEqual([42, 42]);
    expect(patchLines("not a diff")).toBeUndefined();
    expect(patchLines(null)).toBeUndefined();
  });
});

describe("computeOverlays and sidebarCaption", () => {
  it("computes live editing, reading, path, checks, decisions, changes, runs, desktop, and approvals", () => {
    const sessions: Session[] = [
      makeSession({
        id: 1,
        host: "local",
        tool: "claude-code",
        actor: "claude-code",
        episodes: [10],
        now: at("src/commands/add.ts", [10, 13]),
      }),
      makeSession({
        id: 2,
        host: "desktop",
        tool: "codex",
        actor: "codex",
        title: "Remote run",
        updated: NOW - 2_000,
        episodes: [11],
        run: "r1",
      }),
      makeSession({
        id: 3,
        host: "local",
        tool: "cursor",
        actor: "cursor",
        title: "Ended session",
        state: "ended",
        updated: NOW - 2_000,
        ended: NOW - 2_000,
        episodes: [12],
      }),
    ];
    const episodes: Episode[] = [
      {
        id: 10,
        number: 3,
        workspace: "w1",
        session: 1,
        title: "Fix cap",
        actor: "claude-code",
        instruction: null,
        via: "agent-ui",
        state: "running",
        started: NOW - 60_000,
        ended: null,
        counts: { edits: 1, commands: 1, failures: 1 },
        verification: { state: "failed", checks: [] },
        seq: 1,
      },
    ];
    const events: JournalEvent[] = [
      makeEvent({
        seq: 1,
        at: NOW - 8_000,
        files: ["src/budget/calc.ts"],
        detail: { kind: "read", paths: ["src/budget/calc.ts"] },
      }),
      makeEvent({
        seq: 2,
        at: NOW - 5_000,
        files: ["src/commands/add.ts"],
        detail: {
          kind: "edit",
          path: "src/commands/add.ts",
          added: 12,
          removed: 3,
          version: 1,
        },
      }),
      makeEvent({
        seq: 3,
        at: NOW - 4_000,
        files: [],
        detail: {
          kind: "command",
          command: "npm test",
          exitCode: 1,
          failed: true,
          check: true,
          output: "FAIL src/commands/add.ts",
          durationMs: 220,
          declined: false,
        },
      }),
      makeEvent({
        seq: 4,
        at: NOW - 3_000,
        files: ["src/budget/calc.ts"],
        detail: { kind: "read", paths: ["src/budget/calc.ts"] },
      }),
      makeEvent({
        seq: 5,
        at: NOW - 2_000,
        actor: "codex",
        session: 2,
        episode: 11,
        files: ["src/cli/index.ts"],
        detail: { kind: "edit", path: "src/cli/index.ts", added: 5, removed: 1, version: 2 },
      }),
      makeEvent({
        // Ended session should NOT create an editing ring, even if within OVERLAY_NOW_MS.
        seq: 6,
        at: NOW - 1_000,
        actor: "cursor",
        session: 3,
        episode: 12,
        files: ["src/budget/calc.ts"],
        detail: { kind: "edit", path: "src/budget/calc.ts", added: 1, removed: 0, version: 3 },
      }),
    ];
    const decisions: Decision[] = [
      {
        id: 1,
        number: 1,
        workspace: "w1",
        key: "rounding",
        value: "Use integer cents",
        rationale: "Avoid float drift",
        status: "decided",
        actor: "person",
        session: 1,
        episode: 10,
        event: 1,
        paths: ["src/budget/calc.ts", "src/budget/format.ts"],
        supersedes: null,
        replacedBy: null,
        created: NOW - 20_000,
        confirmed: NOW - 20_000,
        seq: 1,
      },
      {
        id: 2,
        number: 2,
        workspace: "w1",
        key: "currency",
        value: "Assume USD",
        rationale: null,
        status: "assumption",
        actor: "claude-code",
        session: 1,
        episode: 10,
        event: 2,
        paths: ["src/budget/calc.ts"],
        supersedes: null,
        replacedBy: null,
        created: NOW - 15_000,
        confirmed: null,
        seq: 2,
      },
    ];
    const runs: CodeRun[] = [
      {
        id: "r1",
        number: 4,
        workspace: "w1",
        title: "Refactor CLI",
        state: "running",
        created: NOW - 50_000,
        updated: NOW - 2_000,
        agents: [{ id: "a1", tool: "codex", host: "desktop", session: 2, state: "running" }],
      } as unknown as CodeRun,
    ];
    const approvals: Approval[] = [
      {
        id: "ap1",
        workspace: "w1",
        session: 1,
        tool: "claude-code",
        kind: "edit",
        state: "pending",
        created: NOW - 1_000,
        detail: { files: [{ path: "src/commands/add.ts" }] },
      } as unknown as Approval,
    ];

    const overlays = computeOverlays({
      graph: SAMPLE_GRAPH,
      now: NOW,
      activity: "hour",
      sessions,
      episodes,
      events,
      decisions,
      approvals,
      runs,
      selectedSession: 1,
    });

    // Each names the file edited or read newest at the node, for the node's line (N-P2-26).
    expect(overlays.editing).toEqual([
      {
        node: "m:src/commands/",
        tool: "claude-code",
        at: NOW - 5_000,
        lines: [10, 13],
        path: "src/commands/add.ts",
      },
    ]);
    expect(overlays.reading).toEqual([
      { node: "m:src/budget/", tool: "claude-code", at: NOW - 3_000, path: "src/budget/calc.ts" },
    ]);
    // Consecutive duplicates collapsed, return visit preserved: budget -> commands -> budget.
    expect(overlays.path).toEqual({
      tool: "claude-code",
      session: 1,
      episode: 3,
      nodes: ["m:src/budget/", "m:src/commands/", "m:src/budget/"],
    });
    expect(overlays.checks).toEqual([
      expect.objectContaining({ node: "m:src/commands/", state: "failed" }),
    ]);
    expect(overlays.decisions).toEqual([{ node: "m:src/budget/", decided: 1, assumptions: 1 }]);
    expect(overlays.changed).toContainEqual(
      expect.objectContaining({
        node: "m:src/commands/",
        text: expect.objectContaining({
          code: "map.changed.delta",
          args: { added: 12, removed: 3 },
        }),
      }),
    );
    expect(overlays.runs).toContainEqual(
      expect.objectContaining({ node: "m:src/cli/", run: 4, tool: "codex" }),
    );
    expect(overlays.desktop).toContainEqual({ node: "m:src/cli/", tool: "codex" });
    expect(overlays.approvals).toEqual(["m:src/commands/"]);

    const caption = sidebarCaption(SAMPLE_GRAPH, overlays);
    expect(caption).toMatchObject({
      code: "map.view.editingAndReading",
      args: { editing: "commands", reading: "budget" },
    });
  });

  it("names in the caption the box edited last and the box read last, by time", () => {
    const touch = (seq: number, ago: number, kind: "edit" | "read", path: string) =>
      makeEvent({
        seq,
        at: NOW - ago,
        detail:
          kind === "edit"
            ? { kind, path, added: 1, removed: 0, version: seq }
            : { kind, paths: [path] },
      });
    const caption = (...events: JournalEvent[]) =>
      sidebarCaption(
        SAMPLE_GRAPH,
        computeOverlays({
          graph: SAMPLE_GRAPH,
          now: NOW,
          activity: "hour",
          sessions: [makeSession({ id: 1 })],
          episodes: [],
          events,
          decisions: [],
          approvals: [],
          runs: [],
        }),
      )?.text;
    const [budget, commands] = ["src/budget/limits.ts", "src/commands/add.ts"];
    expect(caption(touch(1, 6000, "edit", budget), touch(2, 3000, "edit", commands))).toBe(
      "Editing commands",
    );
    expect(caption(touch(1, 6000, "read", budget), touch(2, 3000, "read", commands))).toBe(
      "Read commands",
    );
    // Back at the first box: its newest edit counts, not when it was first touched.
    expect(
      caption(
        touch(1, 6000, "edit", budget),
        touch(2, 4000, "edit", commands),
        touch(3, 2000, "edit", budget),
        touch(4, 1500, "read", budget),
        touch(5, 1000, "read", commands),
      ),
    ).toBe("Editing budget · read commands");
  });

  it("sends each node of the caption with its id and level, so the webview can name it in the person's language", () => {
    const at = NOW - 1_000;
    const overlays: MapOverlays = {
      ...emptyOverlays(),
      editing: [{ node: "o:root", tool: "codex", at }],
      reading: [{ node: "m:src/budget/", tool: "codex", at }],
    };
    expect(sidebarCaption(SAMPLE_GRAPH, overlays)).toEqual({
      code: "map.view.editingAndReading",
      args: {
        editing: "Other files",
        editingNode: "o:root",
        editingLevel: "other",
        reading: "budget",
        readingNode: "m:src/budget/",
        readingLevel: "module",
      },
      text: "Editing Other files · read budget",
    });
    expect(sidebarCaption(SAMPLE_GRAPH, { ...overlays, reading: [] })?.args).toEqual({
      editing: "Other files",
      editingNode: "o:root",
      editingLevel: "other",
    });
  });

  it("names a box of loose files in the caption by the file the agent touches there (G8-DESIGN-5 N5-P2-26)", () => {
    const at = NOW - 1_000;
    const overlays: MapOverlays = {
      ...emptyOverlays(),
      editing: [{ node: "o:root", tool: "codex", at, path: "lemon-e2e/shots.txt" }],
      reading: [{ node: "m:src/budget/", tool: "codex", at, path: "src/budget/limits.ts" }],
    };
    // `Editing shots.txt`, not `Editing Other files in lemon-e2e`; a module keeps its name.
    expect(sidebarCaption(SAMPLE_GRAPH, overlays)).toEqual({
      code: "map.view.editingAndReading",
      args: {
        editing: "shots.txt",
        reading: "budget",
        readingNode: "m:src/budget/",
        readingLevel: "module",
      },
      text: "Editing shots.txt · read budget",
    });
    // A box of loose files the drawn map does not hold, read: named by its file too.
    expect(
      sidebarCaption(SAMPLE_GRAPH, {
        ...emptyOverlays(),
        reading: [{ node: "o:docs/", tool: "codex", at, path: "docs\\notes.md" }],
      }),
    ).toEqual({ code: "map.view.reading", args: { reading: "notes.md" }, text: "Read notes.md" });
  });

  it("cuts the side panel's changes at the window the overlays use (G8-DESIGN-5 N5-P2-32)", () => {
    for (const now of [NOW, NOW + 13 * 3_600_000 + 7, Date.UTC(2031, 5, 1, 0, 0, 0)])
      for (const activity of ["hour", "today", "day", "week"] as const)
        expect(activityStart(activity, now), `${activity} at ${now}`).toBe(
          activityCutoff(activity, now),
        );
  });

  it("names in a Run's line the file its agent edited last at the box, not the box (N4-P2-31)", () => {
    // A Codex agent of Run #4 edited package.json, then README.md, minutes ago: no live ring, the
    // Run's line stays, and names README.md, not the box of loose files they are in.
    const sessions: Session[] = [
      makeSession({ id: 2, tool: "codex", actor: "codex", episodes: [11], run: "r1" }),
    ];
    const events: JournalEvent[] = [
      makeEvent({
        seq: 1,
        at: NOW - 5 * 60_000,
        actor: "codex",
        session: 2,
        episode: 11,
        files: ["package.json"],
        detail: { kind: "edit", path: "package.json", added: 1, removed: 0, version: 1 },
      }),
      makeEvent({
        seq: 2,
        at: NOW - 4 * 60_000,
        actor: "codex",
        session: 2,
        episode: 11,
        files: ["README.md"],
        detail: { kind: "edit", path: "README.md", added: 2, removed: 0, version: 1 },
      }),
    ];
    const runs = [
      {
        id: "r1",
        number: 4,
        workspace: "w1",
        title: "Docs",
        state: "running",
        created: NOW - 600_000,
        updated: NOW - 60_000,
        agents: [{ id: "a1", tool: "codex", host: "local", session: 2, state: "running" }],
      } as unknown as CodeRun,
    ];
    const overlays = computeOverlays({
      graph: SAMPLE_GRAPH,
      now: NOW,
      activity: "hour",
      sessions,
      episodes: [],
      events,
      decisions: [],
      runs,
      selectedSession: null,
    });
    expect(overlays.runs).toEqual([
      {
        node: "o:root",
        run: 4,
        tool: "codex",
        text: {
          code: "flow.overlay.runEditing",
          args: { run: 4, tool: "Codex", path: "README.md" },
          text: "Run #4: Codex editing README.md",
        },
      },
    ]);
    // Round 2: the turn of that agent is over, and nothing is being edited now.
    for (const state of ["idle", "paused", "ended"] as const) {
      const after = computeOverlays({
        graph: SAMPLE_GRAPH,
        now: NOW,
        activity: "hour",
        sessions: sessions.map((s) => ({ ...s, state })),
        episodes: [],
        events,
        decisions: [],
        runs,
        selectedSession: null,
      });
      expect(
        after.runs.map((line) => line.text),
        state,
      ).toEqual([
        {
          code: "flow.overlay.runEdited",
          args: { run: 4, tool: "Codex", path: "README.md" },
          text: "Run #4: Codex edited README.md",
        },
      ]);
    }
  });

  it("draws an edit in another worktree on the map of that worktree only", () => {
    // One call wrote README.md in the session's own tree and in the worktree beside it.
    const edit = (seq: number, tree?: string) =>
      makeEvent({
        seq,
        at: NOW - 2_000,
        session: 1,
        episode: 10,
        files: ["README.md"],
        detail: {
          kind: "edit",
          path: "README.md",
          added: seq,
          removed: 0,
          version: seq,
          ...(tree === undefined ? {} : { tree }),
        },
      });
    const draw = (events: JournalEvent[], tree?: string) =>
      computeOverlays({
        graph: SAMPLE_GRAPH,
        now: NOW,
        activity: "hour",
        sessions: [makeSession({ id: 1, episodes: [10], updated: NOW - 1_000 })],
        episodes: [],
        events,
        decisions: [],
        selectedSession: 1,
        ...(tree === undefined ? {} : { tree }),
      });
    const beside = draw([edit(5, "../wt")]);
    expect([beside.editing, beside.changed, beside.path]).toEqual([[], [], null]);
    expect(draw([edit(3), edit(5, "../wt")]).changed.map((c) => c.text.args.added)).toEqual([3]);
    // The map of a window in the worktree has it, and an edit there of a session in the main one.
    expect(draw([edit(5, "../wt")], "../wt").changed.map((c) => c.text.args.added)).toEqual([5]);
    expect(draw([edit(4, "")]).editing).toHaveLength(1);
  });

  it("names the lines of an edit as the host says them, or as a transcript's patch does", () => {
    const path = "src/commands/add.ts";
    const lines = (now: Session["now"], detail: object = { version: 1 }) =>
      computeOverlays({
        graph: SAMPLE_GRAPH,
        now: NOW,
        activity: "hour",
        sessions: [makeSession({ id: 1, now })],
        episodes: [],
        events: [
          makeEvent({
            seq: 1,
            at: NOW - 1_000,
            files: [path],
            detail: { kind: "edit", path, added: 1, removed: 0, ...detail } as EventDetail,
          }),
        ],
        decisions: [],
      }).editing[0]!.lines;
    expect(lines(at(path, [28, 30]))).toEqual([28, 30]);
    // An older host, an edit whose text before it is not known, and one that WHERE has left.
    expect(lines(null)).toBeUndefined();
    expect(lines(at(path))).toBeUndefined();
    expect(lines(at("src/budget/calc.ts", [1, 2]))).toBeUndefined();
    // WHERE names the file of the same path in another worktree.
    const other = at(path, [28, 30])!;
    expect(lines({ ...other, where: { ...other.where!, tree: "../wt" } })).toBeUndefined();
    // Only a transcript told the edit: it has a patch in place of a version.
    const told = { version: null, patch: "@@ -1,2 +10,4 @@\n+line" };
    expect(lines(at(path), told)).toEqual([10, 13]);
  });

  it("marks checks stale when an edit arrives after the check, and drops rings older than 10s", () => {
    const sessions: Session[] = [makeSession({ id: 1, episodes: [1] })];
    const events: JournalEvent[] = [
      makeEvent({
        seq: 1,
        episode: 1,
        at: NOW - OVERLAY_NOW_MS - 10_000,
        files: ["src/commands/add.ts"],
        detail: { kind: "edit", path: "src/commands/add.ts", added: 2, removed: 0, version: 1 },
      }),
      makeEvent({
        seq: 2,
        episode: 1,
        at: NOW - OVERLAY_NOW_MS - 5_000,
        files: [],
        detail: {
          kind: "command",
          command: "npm test",
          exitCode: 0,
          failed: false,
          check: true,
          output: "ok",
          durationMs: 100,
          declined: false,
        },
      }),
      makeEvent({
        seq: 3,
        episode: 1,
        at: NOW - OVERLAY_NOW_MS - 1_000,
        files: ["src/commands/add.ts"],
        detail: { kind: "edit", path: "src/commands/add.ts", added: 1, removed: 0, version: 2 },
      }),
    ];
    const overlays = computeOverlays({
      graph: SAMPLE_GRAPH,
      now: NOW,
      activity: "hour",
      sessions,
      episodes: [],
      events,
      decisions: [],
    });
    expect(overlays.editing).toEqual([]);
    expect(overlays.checks).toEqual([
      expect.objectContaining({ node: "m:src/commands/", state: "stale" }),
    ]);
  });
});

describe("a read that was not let through (section 4.12)", () => {
  it("lights nothing and is no part of the agent's path", () => {
    const read = (seq: number, path: string, notRead?: boolean) =>
      makeEvent({
        seq,
        at: NOW - 3_000 + seq,
        files: [path],
        detail: { kind: "read", paths: [path], ...(notRead ? { notRead } : {}) },
      });
    const overlays = (events: JournalEvent[]) =>
      computeOverlays({
        graph: SAMPLE_GRAPH,
        now: NOW,
        activity: "hour",
        sessions: [makeSession({ id: 1 })],
        episodes: [],
        events,
        decisions: [],
      });
    const seen = overlays([read(1, "src/budget/calc.ts"), read(2, "src/commands/add.ts")]);
    expect(seen.reading.map((r) => r.path)).toEqual(["src/budget/calc.ts", "src/commands/add.ts"]);
    expect(seen.path?.nodes).toHaveLength(2);
    const kept = overlays([read(1, "src/budget/calc.ts"), read(2, "src/commands/add.ts", true)]);
    expect(kept.reading.map((r) => r.path)).toEqual(["src/budget/calc.ts"]);
    expect(kept.path?.nodes ?? []).not.toEqual(seen.path?.nodes);
    expect(nextOverlayExpiry([read(2, "src/commands/add.ts", true)], NOW)).toBeNull();
  });
});

describe("the checks of a map are those of the checkout it draws (section 12.7)", () => {
  const COMMANDS = "m:src/commands/";
  const RUN = "worktrees/run-7";
  const sessions = [makeSession({ id: 1 }), makeSession({ id: 2, tree: RUN, run: "r7" })];
  const edit = (seq: number, ago: number, session: number, tree?: string) =>
    makeEvent({
      seq,
      at: NOW - ago,
      session,
      files: ["src/commands/add.ts"],
      detail: {
        kind: "edit",
        path: "src/commands/add.ts",
        added: 1,
        removed: 0,
        version: seq,
        ...(tree === undefined ? {} : { tree }),
      },
    });
  const check = (seq: number, ago: number, session: number, failed = false) =>
    makeEvent({
      seq,
      at: NOW - ago,
      session,
      detail: {
        kind: "command",
        command: "npm test",
        exitCode: failed ? 1 : 0,
        failed,
        check: true,
        output: "",
        durationMs: 1000,
        declined: false,
      },
    });
  const marks = (events: JournalEvent[], tree?: string) =>
    computeOverlays({
      graph: SAMPLE_GRAPH,
      now: NOW,
      activity: "hour",
      sessions,
      episodes: [],
      events,
      decisions: [],
      ...(tree === undefined ? {} : { tree }),
    }).checks.map((c) => [c.node, c.state]);

  it("an edit in the worktree of an isolated Run does not make those of the main checkout stale", () => {
    const events = [edit(1, 9000, 1), check(2, 8000, 1), edit(3, 7000, 2)];
    expect(marks(events)).toEqual([[COMMANDS, "passed"]]);
    // An edit the session of the main checkout made in that worktree is none of it either, and one
    // the Run's agent made in the main checkout is.
    expect(marks([...events, edit(4, 6000, 1, RUN)])).toEqual([[COMMANDS, "passed"]]);
    expect(marks([...events, edit(4, 6000, 2, "")])).toEqual([[COMMANDS, "stale"]]);
  });

  it("a check of that worktree says nothing of the main checkout, and all of its own map", () => {
    const events = [edit(1, 9000, 1), check(2, 8000, 1), edit(3, 7000, 2), check(4, 6000, 2, true)];
    expect(marks(events)).toEqual([[COMMANDS, "passed"]]);
    expect(marks(events, RUN)).toEqual([[COMMANDS, "failed"]]);
    expect(marks([...events, edit(5, 5000, 2)], RUN)).toEqual([[COMMANDS, "stale"]]);
  });

  it("an event that changed since keeps its place in time", () => {
    // The host gave the edit and the failed check a newer `seq`: what they say is as old as before.
    const events = [
      check(4, 7000, 1),
      { ...edit(1, 9000, 1), seq: 8 },
      { ...check(2, 8000, 1, true), seq: 9 },
    ];
    expect(marks(events)).toEqual([[COMMANDS, "passed"]]);
  });
});

describe("nextOverlayExpiry (section 12.7)", () => {
  it("names the moment the oldest edit or read of the last 10 s leaves it, else null", () => {
    const ev = (seq: number, at: number, detail: EventDetail) => makeEvent({ seq, at, detail });
    const edit = { kind: "edit", path: "a.ts", added: 1, removed: 0, version: 1 } as const;
    const events = [
      ev(1, NOW - 11_000, edit),
      ev(2, NOW - 9_000, edit),
      ev(3, NOW - 4_000, { kind: "read", paths: ["b.ts"] }),
      ev(4, NOW - 1_000, { kind: "prompt", text: "x", via: "agent-ui" }),
    ];
    expect(nextOverlayExpiry(events, NOW)).toBe(NOW - 9_000 + OVERLAY_NOW_MS);
    expect(nextOverlayExpiry(events.slice(0, 1), NOW)).toBeNull();
    expect(nextOverlayExpiry([], NOW)).toBeNull();
  });
});

describe("agent path (section 12.7, P8)", () => {
  it("follows the newest instruction of the newest running session and numbers the path by the episode its touches name", () => {
    // Section 22.2: an event names its session (14) and its episode, 15 for the first instruction
    // and 16 for the second. Session and episode IDs differ, as in a journal that has seen more
    // than one session.
    const at = NOW - 3_000;
    const ofEpisode =
      (episode: number) =>
      (seq: number, detail: EventDetail, files: string[] = []) =>
        makeEvent({ seq, at: at + seq, session: 14, episode, detail, files });
    const first = ofEpisode(15);
    const second = ofEpisode(16);
    const sessions = [
      makeSession({ id: 12, updated: NOW - 30_000, episodes: [13] }),
      makeSession({ id: 14, updated: at + 9, episodes: [15, 16] }),
    ];
    const episodeOf = (
      id: number,
      number: number,
      title: string,
      instruction: number,
    ): Episode => ({
      id,
      number,
      workspace: "w1",
      session: 14,
      title,
      actor: "claude-code",
      instruction,
      via: "agent-ui",
      state: number === 2 ? "running" : "done",
      started: at,
      ended: number === 2 ? null : at + 3,
      counts: { edits: number === 2 ? 2 : 1, commands: 0, failures: 0 },
      verification: { state: "none", checks: [] },
      seq: number,
    });
    const episodes = [
      episodeOf(15, 1, "First instruction", 2),
      episodeOf(16, 2, "Add a monthly budget cap", 4),
    ];
    const events: JournalEvent[] = [
      makeEvent({
        seq: 1,
        at: NOW - 40_000,
        session: 12,
        episode: 13,
        detail: {
          kind: "command",
          command: "npm test",
          exitCode: 0,
          failed: false,
          check: true,
          output: "",
          durationMs: 1,
          declined: false,
        },
      }),
      first(2, { kind: "prompt", text: "First instruction", via: "agent-ui" }),
      first(3, { kind: "edit", path: "src/cli/main.ts", added: 1, removed: 0, version: 1 }, [
        "src/cli/main.ts",
      ]),
      second(4, { kind: "prompt", text: "Add a monthly budget cap", via: "agent-ui" }),
      second(5, { kind: "read", paths: ["src/budget/limits.ts"] }, ["src/budget/limits.ts"]),
      second(6, { kind: "edit", path: "src/commands/add.ts", added: 2, removed: 0, version: 2 }, [
        "src/commands/add.ts",
      ]),
      second(7, { kind: "edit", path: "src/budget/limits.ts", added: 2, removed: 0, version: 3 }, [
        "src/budget/limits.ts",
      ]),
    ];
    const overlays = computeOverlays({
      graph: SAMPLE_GRAPH,
      now: NOW,
      activity: "hour",
      sessions,
      episodes,
      events,
      decisions: [],
    });
    expect(overlays.path).toEqual({
      tool: "claude-code",
      session: 14,
      episode: 2,
      nodes: ["m:src/budget/", "m:src/commands/", "m:src/budget/"],
    });
    expect(overlays.editing.map((e) => e.node).sort()).toEqual(
      ["m:src/budget/", "m:src/cli/", "m:src/commands/"].sort(),
    );
  });
});

describe("parseMapViewMessage", () => {
  it("accepts ready and valid openTab messages and rejects untrusted shapes", () => {
    expect(parseMapViewMessage({ type: "ready" })).toEqual({ type: "ready" });
    expect(
      parseMapViewMessage({ type: "openTab", tab: "map", host: "local", workspace: "w1" }),
    ).toEqual({ type: "openTab", host: "local", workspace: "w1" });
    expect(
      parseMapViewMessage({
        type: "openTab",
        tab: "map",
        host: "local",
        workspace: "w1",
        node: "m:src/cli/",
      }),
    ).toEqual({ type: "openTab", host: "local", workspace: "w1", node: "m:src/cli/" });

    expect(
      parseMapViewMessage({ type: "openTab", tab: "changes", host: "local", workspace: "w1" }),
    ).toBeNull();
    expect(
      parseMapViewMessage({ type: "openTab", tab: "map", host: 1, workspace: "w1" }),
    ).toBeNull();
    expect(parseMapViewMessage({ type: "other" })).toBeNull();
    expect(parseMapViewMessage(null)).toBeNull();
  });

  it("accepts openFolder in exactly its own shape", () => {
    expect(parseMapViewMessage({ type: "openFolder" })).toEqual({ type: "openFolder" });
    expect(parseMapViewMessage({ type: "openFolder", path: "/etc" })).toBeNull();
    expect(parseMapViewMessage({ type: "openFolder", command: "x" })).toBeNull();
    expect(parseMapViewMessage({ type: "openFolder", workspace: "w1" })).toBeNull();
    expect(parseMapViewMessage({ type: "openfolder" })).toBeNull();
  });
});

describe("MapView provider", () => {
  it("always passes folder = the VS Code workspace folder to flow.graph and opens the tab on click", async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = [];
    const posted: unknown[] = [];
    executeCommand.mockClear();

    const ws: Workspace = {
      id: "w1",
      name: "expense-cli",
      root: "/work/expense-cli",
      seq: 1,
    };
    const fakeState = {
      folder: { path: "/work/expense-cli-wt", uri: vscode.Uri.file("/work/expense-cli-wt") },
      workspace: ws,
      sessions: new Map(),
      events: [],
      episodeList: () => [],
      decisionList: () => [],
    };
    const lemon = {
      context: { extensionUri: vscode.Uri.file("/ext") },
      l10n: {
        language: "en" as const,
        onDidChange: () => ({ dispose() {} }),
        t: (k: string) => k,
        catalog: () => ({}),
      },
      service: {
        status: "ready",
        reason: "",
        get flow() {
          return this.client;
        },
        client: {
          call: vi.fn(async (method: string, params: Record<string, unknown>) => {
            calls.push({ method, params });
            if (method === "flow.graph") return SAMPLE_GRAPH;
            if (method === "approval.list") return { approvals: [] };
            if (method === "coderun.list") return { runs: [] };
            return {};
          }),
        },
        onDidChange: () => ({ dispose() {} }),
        stateFor: () => fakeState,
        stateList: () => [fakeState],
      },
    } as unknown as Lemon;

    const provider = new MapView(lemon);
    const webviewView = {
      visible: true,
      webview: {
        options: {},
        html: "",
        cspSource: "vscode-webview:",
        asWebviewUri: (u: vscode.Uri) => u,
        postMessage: vi.fn(async (m: unknown) => {
          posted.push(m);
          return true;
        }),
        onDidReceiveMessage: () => ({ dispose() {} }),
      },
      onDidChangeVisibility: () => ({ dispose() {} }),
      onDidDispose: () => ({ dispose() {} }),
    } as unknown as vscode.WebviewView;

    provider.resolveWebviewView(webviewView);
    await provider.receive({ type: "ready" });

    const graphCall = calls.find((c) => c.method === "flow.graph");
    expect(graphCall?.params).toMatchObject({
      workspace: "w1",
      folder: "/work/expense-cli-wt",
      level: "module",
      activity: "hour",
    });
    expect(posted.map((m) => (m as { type: string }).type)).toEqual(["init", "state"]);

    await provider.receive({
      type: "openTab",
      tab: "map",
      host: "local",
      workspace: "w1",
      node: "m:src/commands/",
    });
    expect(executeCommand).toHaveBeenCalledWith("lemon.openMap", {
      workspace: "w1",
      node: "m:src/commands/",
    });

    // The empty state without a folder: the folder picker, with no argument; nothing else runs.
    executeCommand.mockClear();
    await provider.receive({ type: "openFolder", path: "/etc" });
    expect(executeCommand).not.toHaveBeenCalled();
    await provider.receive({ type: "openFolder" });
    expect(executeCommand).toHaveBeenCalledTimes(1);
    expect(executeCommand.mock.calls[0]).toEqual(["vscode.openFolder"]);

    provider.dispose();
  });
});

/** A MapView on a fake host whose flow.graph answers through `graph`, and the messages it posts. */
function viewOnFakeHost(
  graph: () => Promise<FlowGraph>,
  journal: { sessions?: Session[]; events?: JournalEvent[] } = {},
) {
  const posted: { type: string; state?: Partial<MapViewState> }[] = [];
  const ws: Workspace = { id: "w1", name: "expense-cli", root: "/work/expense-cli", seq: 1 };
  const fakeState = {
    folder: { path: "/work/expense-cli", uri: vscode.Uri.file("/work/expense-cli") },
    workspace: ws,
    sessions: new Map((journal.sessions ?? []).map((session) => [session.id, session])),
    events: journal.events ?? [],
    episodeList: () => [],
    decisionList: () => [],
  };
  const lemon = {
    context: { extensionUri: vscode.Uri.file("/ext") },
    l10n: {
      language: "en" as const,
      t: (k: string) => k,
      catalog: () => ({}),
      onDidChange: () => ({ dispose() {} }),
    },
    service: {
      status: "ready",
      reason: "",
      get flow() {
        return this.client;
      },
      client: {
        call: vi.fn(async (method: string) => {
          if (method === "flow.graph") return graph();
          if (method === "approval.list") return { approvals: [] };
          if (method === "coderun.list") return { runs: [] };
          return {};
        }),
      },
      onDidChange: () => ({ dispose() {} }),
      stateFor: () => fakeState,
      stateList: () => [fakeState],
    },
  } as unknown as Lemon;
  const provider = new MapView(lemon);
  provider.resolveWebviewView({
    visible: true,
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      asWebviewUri: (u: vscode.Uri) => u,
      postMessage: vi.fn(async (m: unknown) => {
        posted.push(m as (typeof posted)[number]);
        return true;
      }),
      onDidReceiveMessage: () => ({ dispose() {} }),
    },
    onDidChangeVisibility: () => ({ dispose() {} }),
    onDidDispose: () => ({ dispose() {} }),
  } as unknown as vscode.WebviewView);
  return { provider, posted, service: lemon.service as unknown as { status: string } };
}

/** A promise and the function that settles it. */
function gate<T>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (open = resolve));
  return { promise, open };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("MapView push (the sidebar map never resolves on a stale state)", () => {
  const nodeIds = (m: unknown) =>
    ((m as { state?: { graph?: FlowGraph } }).state?.graph?.nodes ?? []).map((n) => n.id);
  const GRAPH_B: FlowGraph = {
    ...SAMPLE_GRAPH,
    revision: SAMPLE_GRAPH.revision + 1,
    nodes: [...SAMPLE_GRAPH.nodes, makeNode({ id: "m:src/new/", name: "new", parent: "d:src/" })],
  };

  it("a push asked for while another build reads flow.graph resolves only once a state built after it is posted", async () => {
    let answer: () => Promise<FlowGraph> = async () => SAMPLE_GRAPH;
    const { provider } = viewOnFakeHost(() => answer());
    await provider.receive({ type: "ready" });

    // A coalesced push starts reading flow.graph; the host then changes and another push is asked.
    const first = gate<FlowGraph>();
    answer = () => first.promise;
    const background = provider.push();
    await settle();
    answer = async () => GRAPH_B;
    let atResolve: unknown = "pending";
    const second = provider.push().then(() => (atResolve = provider.last));
    await settle();
    first.open(SAMPLE_GRAPH);
    await Promise.all([background, second]);

    expect((atResolve as { type: string }).type).toBe("state");
    expect(nodeIds(atResolve)).toContain("m:src/new/");
    provider.dispose();
  });

  it("a ready from a reloaded webview while a build reads flow.graph resolves with a state after its init", async () => {
    let answer: () => Promise<FlowGraph> = async () => SAMPLE_GRAPH;
    const { provider, posted } = viewOnFakeHost(() => answer());
    await provider.receive({ type: "ready" });

    const first = gate<FlowGraph>();
    answer = () => first.promise;
    const background = provider.push();
    await settle();
    answer = async () => SAMPLE_GRAPH;
    let atResolve: unknown = "pending";
    let postedAtResolve = 0;
    const again = provider.receive({ type: "ready" }).then(() => {
      atResolve = provider.last;
      postedAtResolve = posted.length;
    });
    await settle();
    first.open(SAMPLE_GRAPH);
    await Promise.all([background, again]);

    expect((atResolve as { type: string }).type).toBe("state");
    const shown = posted.slice(0, postedAtResolve).map((m) => m.type);
    expect(shown.lastIndexOf("state")).toBeGreaterThan(shown.lastIndexOf("init"));
    provider.dispose();
  });

  it("a language change posts init and keeps the last state in last", async () => {
    const { provider, posted } = viewOnFakeHost(async () => SAMPLE_GRAPH);
    await provider.receive({ type: "ready" });
    provider.languageChanged();
    await settle();
    expect(posted.map((m) => m.type)).toEqual(["init", "state", "init"]);
    expect(provider.last?.type).toBe("state");
    provider.dispose();
  });
});

describe("the sidebar's rings by the clock of the state that draws them (P2-10)", () => {
  it("an edit that leaves its 10 s while the host is read draws no ring", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW);
      const at = NOW - 9_900;
      const event = (seq: number, when: number) =>
        ({
          id: seq,
          seq,
          at: when,
          recorded: when,
          workspace: "w1",
          session: 1,
          episode: null,
          actor: "claude-code",
          kind: "edit",
          tool: null,
          files: ["src/commands/add.ts"],
          detail: { kind: "edit", path: "src/commands/add.ts", added: 1, removed: 0, version: 1 },
        }) as unknown as JournalEvent;
      const session = {
        id: 1,
        seq: 1,
        workspace: "w1",
        tool: "claude-code",
        actor: "claude-code",
        state: "running",
        started: at,
        updated: at,
        ended: null,
        episodes: [],
      } as unknown as Session;
      const events = [event(1, at)];
      // The host takes 300 ms, in which the edit becomes older than 10 s.
      const { provider, posted } = viewOnFakeHost(
        async () => {
          vi.setSystemTime(Date.now() + 300);
          return SAMPLE_GRAPH;
        },
        { sessions: [session], events },
      );
      await provider.receive({ type: "ready" });
      const last = () => posted.filter((m) => m.type === "state").at(-1)!.state!;
      expect(last().overlays!.editing).toEqual([]);
      expect(last().now).toBe(NOW + 300);

      // A ring that is drawn leaves 10 s after its edit, with no message of the host.
      events[0] = event(1, Date.now() - 9_000);
      await provider.push();
      const drawn = last().now! - events[0].at;
      expect(drawn).toBeLessThan(10_000);
      expect(last().overlays!.editing.map((e) => e.node)).toEqual(["m:src/commands/"]);
      await vi.advanceTimersByTimeAsync(10_000 - drawn + 1);
      expect(last().overlays!.editing).toEqual([]);
      provider.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a map the host refuses to read (section 12.5)", () => {
  it("names a folder outside the repository by its code, so that both languages have it", async () => {
    const { provider } = viewOnFakeHost(async () => {
      throw new Error("This folder is not part of the workspace.");
    });
    await provider.receive({ type: "ready" });
    expect(provider.last).toMatchObject({
      type: "unavailable",
      reason: {
        code: "flow.folder.outside",
        text: read("webview/l10n/map.en.json")["flow.folder.outside"],
      },
    });
    expect(read("webview/l10n/map.ko.json")["flow.folder.outside"]).toMatch(/[가-힣]/);
    provider.dispose();
    // The client says a refusal with a code in the person's language, so the code decides.
    const korean = "이 폴더는 작업 영역에 속하지 않습니다.";
    for (const code of ["flow.folder.outside", "flow.refused.noFolder"]) {
      const coded = viewOnFakeHost(async () => {
        throw new HostError("not_found", korean, true, code);
      });
      await coded.provider.receive({ type: "ready" });
      expect(coded.provider.last).toMatchObject({
        type: "unavailable",
        reason: { code, text: korean },
      });
      coded.provider.dispose();
    }
    const other = viewOnFakeHost(async () => {
      throw new Error("The host is busy.");
    });
    await other.provider.receive({ type: "ready" });
    expect(other.provider.last).toMatchObject({
      reason: { code: "map.unavailable.loadFailed", text: "The host is busy." },
    });
    other.provider.dispose();
  });
});

describe("the sidebar map while the host is not running (section 6.10, G8-HOSTDOWN-1)", () => {
  it("keeps the map it drew under the host notice, and reads it again once the host answers", async () => {
    const { provider, posted, service } = viewOnFakeHost(async () => SAMPLE_GRAPH);
    await provider.receive({ type: "ready" });
    expect(provider.last).toMatchObject({ type: "state", state: { graph: SAMPLE_GRAPH } });
    service.status = "unreachable";
    await provider.push();
    expect(provider.last).toMatchObject({
      type: "state",
      state: { graph: SAMPLE_GRAPH, reach: { state: "unreachable" } },
    });
    service.status = "connected";
    await provider.push();
    expect(provider.last?.type === "state" && "reach" in provider.last.state).toBe(false);
    expect(posted.at(-1)?.type).toBe("state");
    provider.dispose();
  });

  it("a view that drew no map shows the host notice alone", async () => {
    const { provider, service } = viewOnFakeHost(async () => SAMPLE_GRAPH);
    service.status = "unreachable";
    await provider.receive({ type: "ready" });
    expect(provider.last).toMatchObject({
      type: "unavailable",
      reason: { code: "common.host.notRunning" },
      reach: { state: "unreachable", lastReached: null },
    });
    provider.dispose();
  });
});

describe("the marks of one session (G8-DEMO-2 item 1, G8-DESIGN-6 N6-P2-7, G8-DESIGN-7 P2-4)", () => {
  const edit = (seq: number, path: string, more: Record<string, unknown> = {}) =>
    makeEvent({
      seq,
      at: NOW - 5_000 + seq * 100,
      detail: { kind: "edit", path, added: 4, removed: 1, version: seq, ...more },
    });
  const marks = (sessions: Session[], events: JournalEvent[]) =>
    computeOverlays({
      graph: SAMPLE_GRAPH,
      now: NOW,
      activity: "hour",
      sessions,
      episodes: [],
      events,
      decisions: [],
      selectedSession: 1,
    });
  const driven = (state: NonNullable<Session["process"]>["state"]) =>
    ({ state }) as NonNullable<Session["process"]>;
  const touches = [
    makeEvent({
      seq: 1,
      at: NOW - 3_000,
      detail: { kind: "read", paths: ["src/budget/limits.ts"] },
    }),
    edit(2, "src/commands/add.ts"),
  ];

  it("draws the editing and reading marks while the session runs", () => {
    const overlays = marks([makeSession({ id: 1 })], touches);
    expect(overlays.editing.map((e) => e.node)).toEqual(["m:src/commands/"]);
    expect(overlays.reading.map((r) => r.node)).toEqual(["m:src/budget/"]);
  });

  it("draws them while the session waits for the person within its turn", () => {
    const overlays = marks([makeSession({ id: 1, process: driven("waiting") })], touches);
    expect(overlays.editing.map((e) => e.node)).toEqual(["m:src/commands/"]);
  });

  it.each([
    ["ended", makeSession({ id: 1, state: "ended" })],
    ["paused", makeSession({ id: 1, state: "paused" })],
    ["failed", makeSession({ id: 1, process: driven("failed") })],
    ["interrupted", makeSession({ id: 1, process: driven("interrupted") })],
    ["whose agent ended", makeSession({ id: 1, process: driven("ended") })],
    ["whose agent is paused", makeSession({ id: 1, process: driven("paused") })],
    // The one rule of shared/running.ts: a turn that is over, and one that is being paused.
    ["idle", makeSession({ id: 1, state: "idle" })],
    ["whose agent is idle", makeSession({ id: 1, process: driven("idle") })],
    ["whose agent is being paused", makeSession({ id: 1, process: driven("pausing") })],
  ])("keeps only the path of a session that is %s", (_, session) => {
    const overlays = marks([session], touches);
    expect(overlays.editing).toEqual([]);
    expect(overlays.reading).toEqual([]);
    expect(overlays.path?.nodes).toEqual(["m:src/budget/", "m:src/commands/"]);
    expect(overlays.changed.map((c) => c.node)).toEqual(["m:src/commands/"]);
  });

  it("names the newest edit and the newest read under the sidebar's map, whatever their order", () => {
    const touch = (node: string, seconds: number) => ({
      node,
      tool: "claude-code",
      at: NOW - seconds * 1_000,
    });
    const overlays: MapOverlays = {
      ...emptyOverlays(),
      editing: [touch("m:src/commands/", 8), touch("m:src/cli/", 1), touch("o:root", 4)],
      reading: [touch("m:src/cli/", 9), touch("m:src/budget/", 2)],
    };
    expect(sidebarCaption(SAMPLE_GRAPH, overlays)?.args).toMatchObject({
      editingNode: "m:src/cli/",
      readingNode: "m:src/budget/",
    });
  });

  it("says that a box has a new file where an edit created one (section 12.7)", () => {
    const created = marks(
      [makeSession({ id: 1 })],
      [
        edit(1, "src/budget/limits.ts", { added: 52, removed: 0, created: true }),
        edit(2, "src/budget/limits.ts", { added: 3, removed: 2 }),
        edit(3, "src/commands/add.ts", { added: 60, removed: 0 }),
      ],
    );
    expect(created.changed).toEqual([
      {
        node: "m:src/budget/",
        text: {
          code: "map.changed.new",
          args: { added: 55, removed: 2 },
          text: "new · +55 −2",
        },
      },
      // Only added lines: an older file may have grown, so nothing says it is new.
      {
        node: "m:src/commands/",
        text: { code: "map.changed.delta", args: { added: 60, removed: 0 }, text: "+60 −0" },
      },
    ]);
  });
});
