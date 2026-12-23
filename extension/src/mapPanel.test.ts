// Unit tests for the Project Map tab controller, parser, and manifest contributions
// (docs/extension.md sections 6.1, 12.5, 12.6, 12.8 and 23).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAP_PANEL_COMMANDS,
  MAX_VISIBLE_NODES,
  MapPanelController,
  parseMapPanelMessage,
  safeWorkspacePath,
  visibleBoxCount,
  type MapPanelEnv,
} from "./mapPanel";
import type { FlowGraph, FlowMethods, FlowNode, FlowNodeResult } from "./shared/flow";
import type { JournalEvent, Session, Workspace } from "./shared/journal";
import type { MapTabState, ToWebview } from "./shared/messages";

const read = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<string, any>;
const manifest = read("package.json");
const en = read("package.nls.json");
const ko = read("package.nls.ko.json");

function titles(id: string): [string, string] {
  const command = manifest.contributes.commands.find((c: { command: string }) => c.command === id);
  const key = String(command?.title ?? "").replace(/^%|%$/g, "");
  return [en[key], ko[key]];
}

const NOW = Date.UTC(2030, 0, 15, 10, 45, 0);

const WORKSPACE: Workspace = {
  id: "w1",
  name: "expense-cli",
  root: "/work/expense-cli",
  seq: 1,
};

const SESSION: Session = {
  id: 1,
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
  episodes: [1],
  host: "local",
  seq: 1,
};

const EVENT: JournalEvent = {
  id: 1,
  seq: 1,
  workspace: "w1",
  session: 1,
  episode: 1,
  at: NOW,
  actor: "claude-code",
  kind: "prompt",
  summary: "",
  summaryCode: null,
  files: [],
  detail: { kind: "prompt", text: "", via: "agent-ui" },
  call: null,
  confidence: null,
  step: null,
};

function makeNode(overrides: Partial<FlowNode> & { id: string; name: string }): FlowNode {
  return {
    level: "module",
    path: "",
    language: "ts",
    entry: null,
    face: null,
    files: 2,
    modules: 1,
    lines: 80,
    unresolved: 0,
    parent: null,
    openable: true,
    open: false,
    tests: null,
    ...overrides,
  };
}

function makeGraph(overrides: Partial<FlowGraph> = {}): FlowGraph {
  return {
    level: "module",
    revision: 1,
    nodes: [
      makeNode({ id: "m:src/cli/", name: "cli", path: "src/cli", entry: "bin" }),
      makeNode({ id: "m:src/commands/", name: "commands", path: "src/commands" }),
    ],
    edges: [
      {
        from: "m:src/cli/",
        to: "m:src/commands/",
        kinds: ["import"],
        count: 2,
        typeOnly: false,
        cfg: false,
      },
    ],
    entries: ["m:src/cli/"],
    layers: { "m:src/cli/": 0, "m:src/commands/": 1 },
    clusters: [],
    excluded: { patterns: [], files: 0 },
    indexing: null,
    read: NOW,
    ...overrides,
  };
}

function makeNodeDetail(node: FlowNode): FlowNodeResult {
  return {
    node,
    imports: [],
    importers: [],
    files: [],
    overlays: [],
    changes: [],
    impact: {
      level: "module",
      start: { path: node.path, symbol: null },
      chain: [],
      files: [],
      modules: [],
      tests: [],
      decisions: [],
      episodes: [],
      entries: [],
      commands: [],
      inferences: [],
      run: ["npm test"],
      notReached: [],
      depth: 2,
    },
    why: { episodes: [], steps: [], decisions: [] },
  };
}

function setup(
  overrides: Partial<MapPanelEnv> = {},
  initial?: ConstructorParameters<typeof MapPanelController>[1],
) {
  const posted: ToWebview[] = [];
  const env: MapPanelEnv = {
    host: "local",
    workspace: "w1",
    platform: "linux",
    workspaceRecord: () => WORKSPACE,
    folder: () => "/work/expense-cli-wt",
    top: () => overrides.folder?.() ?? "/work/expense-cli-wt",
    unavailable: () => null,
    init: () => ({
      type: "init",
      language: "en",
      catalog: {},
      keys: {
        interrupt: "Esc",
        find: "Ctrl+F",
        map: "Alt+M",
        changes: "Alt+C",
        impact: "Alt+I",
        approve: "Ctrl+Enter",
      },
    }),
    graph: vi.fn(async () => makeGraph()),
    node: vi.fn(async ({ node }) =>
      makeNodeDetail(makeNode({ id: node, name: node.split("/").filter(Boolean).pop() ?? node })),
    ),
    find: vi.fn(async () => ({
      matches: [
        {
          node: "f:src/commands/add.ts",
          path: "src/commands/add.ts",
          symbol: "addExpense",
          line: 12,
        },
      ],
    })),
    refresh: vi.fn(async () => ({ revision: 2, changed: 1, ms: 40 })),
    status: vi.fn(async () => ({ revision: 2, files: 12, generated: NOW, indexing: null })),
    journalData: vi.fn(async () => ({
      sessions: [],
      episodes: [],
      events: [],
      decisions: [],
      approvals: [],
      runs: [],
    })),
    journalLocal: vi.fn(() => ({ sessions: [], episodes: [], events: [], decisions: [] })),
    post: vi.fn(async (m: ToWebview) => {
      posted.push(m);
    }),
    openFile: vi.fn(async () => {}),
    showDiff: vi.fn(async () => {}),
    reveal: vi.fn(async () => {}),
    openTab: vi.fn(async () => {}),
    revertPreview: vi.fn(async () => {}),
    runTests: vi.fn(async () => {}),
    decide: vi.fn(async () => {}),
    selectSession: vi.fn(async () => {}),
    editExclude: vi.fn(async () => {}),
    runCommand: vi.fn(async () => {}),
    now: () => NOW,
    setTimer: (run, ms) => setTimeout(run, ms),
    clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
    ...overrides,
  };
  const controller = new MapPanelController(env, initial);
  return { env, posted, controller };
}

function lastState(posted: ToWebview[]): MapTabState {
  for (let i = posted.length - 1; i >= 0; i--) {
    const m = posted[i]!;
    if (m.type === "state") return m.state as MapTabState;
  }
  throw new Error("no state message posted");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("mapPanel manifest", () => {
  it("contributes each command of the slice with an English and a Korean title", () => {
    for (const id of MAP_PANEL_COMMANDS) {
      const [english, korean] = titles(id);
      expect(english, id).toMatch(/\w/);
      expect(korean, id).toMatch(/[\uac00-\ud7a3]/);
    }
  });

  it("binds ctrl+f in the Project Map tab only", () => {
    const find = manifest.contributes.keybindings.find(
      (k: { command: string }) => k.command === "lemon.findInMap",
    );
    expect(find).toMatchObject({
      key: "ctrl+f",
      when: "activeWebviewPanelId == 'lemon.mapPanel' && !inQuickOpen",
    });
  });
});

describe("parseMapPanelMessage", () => {
  it("accepts valid map messages and rejects malformed or unauthorized payloads", () => {
    expect(parseMapPanelMessage({ type: "ready" })).toEqual({ type: "ready" });
    expect(parseMapPanelMessage({ type: "mapLevel", level: "cluster" })).toEqual({
      type: "mapLevel",
      level: "cluster",
    });
    expect(parseMapPanelMessage({ type: "mapLevel", level: "bogus" })).toBeNull();
    expect(
      parseMapPanelMessage({ type: "mapOpen", host: "local", workspace: "w1", node: "m:src/" }),
    ).toEqual({ type: "mapOpen", host: "local", workspace: "w1", node: "m:src/" });
    expect(
      parseMapPanelMessage({ type: "mapSelect", host: "local", workspace: "w1", node: null }),
    ).toEqual({ type: "mapSelect", host: "local", workspace: "w1", node: null });
    expect(
      parseMapPanelMessage({
        type: "mapOptions",
        path: false,
        checks: true,
        decisions: false,
        external: true,
        typeOnly: false,
        activity: "week",
      }),
    ).toEqual({
      type: "mapOptions",
      path: false,
      checks: true,
      decisions: false,
      external: true,
      typeOnly: false,
      activity: "week",
    });
    expect(parseMapPanelMessage({ type: "mapOptions", activity: "century" })).toBeNull();
    expect(
      parseMapPanelMessage({ type: "mapFind", host: "local", workspace: "w1", query: "add" }),
    ).toEqual({ type: "mapFind", host: "local", workspace: "w1", query: "add" });
    expect(parseMapPanelMessage({ type: "mapRefresh", host: "local", workspace: "w1" })).toEqual({
      type: "mapRefresh",
      host: "local",
      workspace: "w1",
    });
    expect(parseMapPanelMessage({ type: "mapEditExclude" })).toEqual({ type: "mapEditExclude" });
    expect(
      parseMapPanelMessage({
        type: "runTests",
        host: "local",
        workspace: "w1",
        commands: ["npm test"],
      }),
    ).toEqual({ type: "runTests", host: "local", workspace: "w1", commands: ["npm test"] });
    expect(
      parseMapPanelMessage({ type: "runTests", host: "local", workspace: "w1", commands: [] }),
    ).toBeNull();
    expect(parseMapPanelMessage({ type: "command", command: "lemon.refresh" })).toEqual({
      type: "command",
      command: "lemon.refresh",
    });
    expect(parseMapPanelMessage({ type: "command", command: "workbench.action.quit" })).toBeNull();
    expect(parseMapPanelMessage(null)).toBeNull();
  });
});

describe("safeWorkspacePath", () => {
  it("resolves paths inside root and rejects escapes", () => {
    expect(safeWorkspacePath("/work/app", "", "linux")).toBe("/work/app");
    expect(safeWorkspacePath("/work/app", "src/a.ts", "linux")).toBe("/work/app/src/a.ts");
    expect(safeWorkspacePath("/work/app", "../etc/passwd", "linux")).toBeNull();
    expect(safeWorkspacePath("/work/app", "src/\0a.ts", "linux")).toBeNull();
    expect(safeWorkspacePath("/work/app", "/other/file.ts", "linux")).toBeNull();
  });
});

describe("MapPanelController", () => {
  it("gives up a graph that waits its turn once the tab moved on, and keeps the newest one", async () => {
    const waiting: { open: string[]; wanted: () => boolean; answer: () => void }[] = [];
    const { controller, posted, env } = setup();
    await controller.receive({ type: "ready" });
    vi.mocked(env.graph).mockImplementation(
      (params, wanted) =>
        new Promise((resolve) =>
          waiting.push({
            open: params.open,
            wanted: wanted ?? (() => true),
            answer: () => resolve(makeGraph()),
          }),
        ),
    );
    const open = (node: string) =>
      controller.receive({ type: "mapOpen", host: "local", workspace: "w1", node });
    const first = open("m:src/cli/");
    expect(waiting.map((w) => w.wanted())).toEqual([true]);
    const second = open("m:src/commands/");
    expect(waiting.map((w) => w.wanted())).toEqual([false, true]);
    expect(waiting[1]!.open).toEqual(["m:src/cli/", "m:src/commands/"]);
    // Every graph asked for is answered in turn; the tab ends on what both boxes open.
    let done = false;
    void Promise.all([first, second]).then(() => (done = true));
    while (!done) {
      waiting.shift()?.answer();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(lastState(posted).graph).toEqual(makeGraph());
    controller.dispose();
  });

  it("always passes folder = the VS Code workspace folder to every flow.* call", async () => {
    const { env, controller } = setup();
    await controller.receive({ type: "ready" });
    expect(env.graph).toHaveBeenCalledWith(
      expect.objectContaining({ workspace: "w1", folder: "/work/expense-cli-wt" }),
      expect.any(Function),
    );

    await controller.receive({
      type: "mapSelect",
      host: "local",
      workspace: "w1",
      node: "m:src/cli/",
    });
    expect(env.node).toHaveBeenCalledWith({
      workspace: "w1",
      folder: "/work/expense-cli-wt",
      node: "m:src/cli/",
    });

    await controller.receive({
      type: "mapFind",
      host: "local",
      workspace: "w1",
      query: "add",
    });
    expect(env.find).toHaveBeenCalledWith({
      workspace: "w1",
      folder: "/work/expense-cli-wt",
      query: "add",
      limit: 30,
    });

    await controller.receive({ type: "mapRefresh", host: "local", workspace: "w1" });
    expect(env.refresh).toHaveBeenCalledWith({
      workspace: "w1",
      folder: "/work/expense-cli-wt",
    });
  });

  it("defaults clustered workspaces to cluster level on first load", async () => {
    const graphSpy = vi.fn(async ({ level }: { level: string }) =>
      makeGraph({
        level: level as FlowGraph["level"],
        clusters: [{ node: "c:packages/a/", modules: 12, files: 120, opened: null }],
      }),
    );
    const { controller, posted } = setup({ graph: graphSpy });
    await controller.receive({ type: "ready" });
    expect(graphSpy).toHaveBeenCalledTimes(2);
    expect(graphSpy.mock.calls[1]![0].level).toBe("cluster");
    expect(lastState(posted).graph?.level).toBe("cluster");
  });

  it("tells the host when the person's day starts, only while Activity is today (G8-FIRSTFIX-1)", async () => {
    // Clusters on the first load ask twice; a selection inside a closed box asks once more.
    const graphSpy = vi.fn(async (params: FlowMethods["flow.graph"]["params"]) =>
      makeGraph({
        level: params.level,
        clusters: [{ node: "c:packages/a/", modules: 12, files: 120, opened: null }],
      }),
    );
    const nodeSpy = vi.fn(async ({ node }: { node: string }) =>
      makeNodeDetail(
        makeNode({
          id: node,
          name: node,
          parent: node.startsWith("f:") ? "m:src/commands/" : null,
        }),
      ),
    );
    const today = { type: "mapOptions", activity: "today" } as const;
    const { controller } = setup({ graph: graphSpy, node: nodeSpy });
    await controller.receive({ type: "ready" });
    // The other windows start at a time the host works out alone, and a host from before this
    // parameter refuses it: desktop's may be one.
    for (const [params] of graphSpy.mock.calls) expect(params).not.toHaveProperty("today");
    graphSpy.mockClear();
    await controller.receive(today);
    await controller.receive({
      type: "mapSelect",
      host: "local",
      workspace: "w1",
      node: "f:src/commands/add.ts",
    });
    // Opening a box asks by itself.
    const asked = graphSpy.mock.calls.length;
    expect(asked).toBeGreaterThanOrEqual(2);
    await controller.receive({
      type: "mapOpen",
      host: "local",
      workspace: "w1",
      node: "c:packages/a/",
    });
    expect(graphSpy.mock.calls.length).toBeGreaterThan(asked);
    for (const [params] of graphSpy.mock.calls)
      expect(params).toMatchObject({
        activity: "today",
        today: new Date(NOW).setHours(0, 0, 0, 0),
      });
  });

  it("refuses to expand a box when visible nodes would exceed 300 and shows a notice", async () => {
    const hugeNodes = Array.from({ length: MAX_VISIBLE_NODES + 5 }, (_, i) =>
      makeNode({
        id: `f:src/f${i}.ts`,
        name: `f${i}.ts`,
        level: "file",
        path: `src/f${i}.ts`,
        parent: "m:src/huge/",
        openable: false,
      }),
    );
    expect(visibleBoxCount(makeGraph({ nodes: hugeNodes }))).toBe(MAX_VISIBLE_NODES + 5);

    const graphSpy = vi.fn(async ({ open }: { open: string[] }) =>
      open.includes("m:src/huge/") ? makeGraph({ nodes: hugeNodes }) : makeGraph(),
    );
    const { controller, posted } = setup({ graph: graphSpy });
    await controller.receive({ type: "ready" });
    await controller.receive({
      type: "mapOpen",
      host: "local",
      workspace: "w1",
      node: "m:src/huge/",
    });

    expect(controller.open.has("m:src/huge/")).toBe(false);
    // No other folder is open: there is none to close first (G8-LIVEFIX-1).
    expect(lastState(posted).notice).toMatchObject({
      code: "map.limit.parts",
      args: { limit: MAX_VISIBLE_NODES },
    });
  });

  it("names another open folder to close first, and shows a found file with its folder closed", async () => {
    const files = (count: number, parent: string) =>
      Array.from({ length: count }, (_, i) =>
        makeNode({ id: `f:${parent}${i}`, name: `${i}`, level: "file", parent, openable: false }),
      );
    const graph = vi.fn(async ({ open }: { open: string[] }) =>
      makeGraph({
        level: "cluster",
        nodes: ["c:a/", "c:b/"].flatMap((id) => [
          makeNode({ id, name: id, level: "cluster", open: open.includes(id) }),
          ...(open.includes(id) ? files(200, id) : []),
        ]),
      }),
    );
    const node = vi.fn(async ({ node: id }: { node: string }) =>
      makeNodeDetail(makeNode({ id, name: id, parent: id.startsWith("f:") ? "c:b/" : null })),
    );
    const { controller, posted } = setup({ graph, node });
    await controller.receive({ type: "ready" });
    const open = { type: "mapOpen", host: "local", workspace: "w1" };
    await controller.receive({ ...open, node: "c:a/" });
    expect(lastState(posted).notice).toBeNull();
    await controller.receive({ ...open, node: "c:b/" });
    expect(lastState(posted).notice?.code).toBe("map.limit.300");
    const select = { type: "mapSelect", host: "local", workspace: "w1", node: "f:c:b/7" };
    await controller.receive(select);
    expect(lastState(posted).notice?.code).toBe("map.limit.300");
    expect(lastState(posted).node?.node.id).toBe("f:c:b/7");
    // What the notice says works: with the other one closed the file's folder opens.
    await controller.receive({ type: "mapClose", host: "local", workspace: "w1", node: "c:a/" });
    await controller.receive(select);
    expect(lastState(posted).notice).toBeNull();
    expect(controller.open.has("c:b/")).toBe(true);
  });

  it("opens closed cluster/module ancestors when selecting a Find match (P14)", async () => {
    const nodeSpy = vi.fn(async ({ node }: { node: string }) => {
      if (node === "f:packages/pay/src/tax.ts") {
        return makeNodeDetail(
          makeNode({
            id: node,
            name: "tax.ts",
            level: "file",
            path: "packages/pay/src/tax.ts",
            parent: "m:packages/pay/src/",
            openable: false,
          }),
        );
      }
      if (node === "m:packages/pay/src/") {
        return makeNodeDetail(
          makeNode({
            id: node,
            name: "src",
            level: "module",
            path: "packages/pay/src",
            parent: "c:packages/pay/",
          }),
        );
      }
      return makeNodeDetail(
        makeNode({
          id: "c:packages/pay/",
          name: "pay",
          level: "cluster",
          path: "packages/pay",
          parent: null,
        }),
      );
    });
    const graphSpy = vi.fn(async ({ open }: { open: string[] }) => {
      const nodes: FlowNode[] = [
        makeNode({
          id: "c:packages/pay/",
          name: "pay",
          level: "cluster",
          path: "packages/pay",
          open: open.includes("c:packages/pay/"),
        }),
      ];
      if (open.includes("c:packages/pay/") && open.includes("m:packages/pay/src/")) {
        nodes.push(
          makeNode({
            id: "f:packages/pay/src/tax.ts",
            name: "tax.ts",
            level: "file",
            path: "packages/pay/src/tax.ts",
            parent: "m:packages/pay/src/",
            openable: false,
          }),
        );
      }
      return makeGraph({ level: "cluster", nodes });
    });

    const { controller, posted } = setup({ graph: graphSpy, node: nodeSpy }, { level: "cluster" });
    await controller.receive({ type: "ready" });
    await controller.receive({
      type: "mapSelect",
      host: "local",
      workspace: "w1",
      node: "f:packages/pay/src/tax.ts",
    });

    expect(controller.open.has("c:packages/pay/")).toBe(true);
    expect(controller.open.has("m:packages/pay/src/")).toBe(true);
    const st = lastState(posted);
    expect(st.selected).toBe("f:packages/pay/src/tax.ts");
    expect(st.graph?.nodes.some((n) => n.id === "f:packages/pay/src/tax.ts")).toBe(true);
  });

  it("polls flow.status with folder while indexing and refreshes when done", async () => {
    let done = false;
    const graphSpy = vi.fn(async () =>
      done
        ? makeGraph({ indexing: null })
        : makeGraph({ nodes: [], edges: [], indexing: { done: 4, total: 20 } }),
    );
    const statusSpy = vi.fn(async () => {
      done = true;
      return { revision: 2, files: 20, generated: NOW, indexing: null };
    });

    const { controller, posted } = setup({ graph: graphSpy, status: statusSpy });
    await controller.receive({ type: "ready" });
    expect(lastState(posted).graph?.indexing).toEqual({ done: 4, total: 20 });

    await vi.advanceTimersByTimeAsync(500);
    expect(statusSpy).toHaveBeenCalledWith({ workspace: "w1", folder: "/work/expense-cli-wt" });
    expect(lastState(posted).graph?.indexing).toBeNull();
    expect(lastState(posted).graph?.nodes.length).toBe(2);
    controller.dispose();
  });

  it("handles actions, language switching without reload, focusNode, and unavailable host", async () => {
    let unavailableReason: { code: string; args: Record<string, never>; text: string } | null =
      null;
    const { env, controller, posted } = setup({ unavailable: () => unavailableReason });

    await controller.receive({ type: "ready" });
    await controller.receive({ type: "mapEditExclude" });
    expect(env.editExclude).toHaveBeenCalledTimes(1);

    await controller.receive({
      type: "runTests",
      host: "local",
      workspace: "w1",
      commands: ["npm test"],
    });
    expect(env.runTests).toHaveBeenCalledWith(["npm test"]);

    await controller.receive({ type: "reveal", workspace: "w1", path: "../outside" });
    expect(env.reveal).not.toHaveBeenCalled();
    await controller.receive({ type: "reveal", workspace: "w1", path: "src/cli" });
    expect(env.reveal).toHaveBeenCalledWith("/work/expense-cli-wt/src/cli");

    await controller.languageChanged();
    expect(posted[posted.length - 1]?.type).toBe("init");

    await controller.sendFindKey();
    expect(posted[posted.length - 1]).toEqual({ type: "key", command: "find" });

    unavailableReason = { code: "map.unavailable.unreachable", args: {}, text: "Host down" };
    await controller.push();
    expect(posted[posted.length - 1]).toMatchObject({
      type: "unavailable",
      reason: { code: "map.unavailable.unreachable" },
    });
  });

  it("mapSelect resolves only once a state showing the selection is posted, also while a background push runs (real.ts openMap)", async () => {
    let releaseBgGraph!: (g: FlowGraph) => void;
    let calls = 0;
    const graphSpy = vi.fn(async () => {
      calls += 1;
      if (calls === 2) {
        return new Promise<FlowGraph>((resolve) => {
          releaseBgGraph = resolve;
        });
      }
      return makeGraph();
    });

    const { controller, posted } = setup({ graph: graphSpy });
    await controller.receive({ type: "ready" });
    const beforeCount = posted.length;

    // 1. A journal-driven (coalescer) push starts while nothing is selected.
    const bgPush = controller.push();
    expect(calls).toBe(2);

    // 2. While that push waits on flow.graph, the person selects a module. What `last` holds at
    // the moment the selection resolves is what the e2e test reads.
    let lastAtResolve: ToWebview | null = null;
    const selectDone = controller
      .receive({ type: "mapSelect", host: "local", workspace: "w1", node: "m:src/commands/" })
      .then(() => {
        lastAtResolve = controller.last;
      });
    for (let i = 0; i < 20; i++) await Promise.resolve();

    // 3. The background flow.graph answers.
    releaseBgGraph(makeGraph());
    await Promise.all([bgPush, selectDone]);

    expect(lastAtResolve).not.toBeNull();
    const atResolve = lastAtResolve as unknown as Extract<ToWebview, { type: "state" }>;
    expect(atResolve.type).toBe("state");
    expect((atResolve.state as MapTabState).selected).toBe("m:src/commands/");
    expect((atResolve.state as MapTabState).node?.node.id).toBe("m:src/commands/");
    // The background build that started before the selection is not posted over it.
    const postedAfter = posted
      .slice(beforeCount)
      .filter((m): m is Extract<ToWebview, { type: "state" }> => m.type === "state");
    expect(postedAfter.length).toBeGreaterThanOrEqual(1);
    for (const msg of postedAfter) {
      expect((msg.state as MapTabState).selected).toBe("m:src/commands/");
    }
  });

  it("a selection resolves while merges keep arriving faster than a build (P14)", async () => {
    // Each build reads the host for 120 ms; the journal changes every 50 ms, as a busy session does.
    const graph = vi.fn(
      () => new Promise<FlowGraph>((resolve) => setTimeout(() => resolve(makeGraph()), 120)),
    );
    const { controller } = setup({ graph });
    const ready = controller.receive({ type: "ready" });
    await vi.advanceTimersByTimeAsync(200);
    await ready;
    let selected = false;
    const select = controller
      .receive({ type: "mapSelect", host: "local", workspace: "w1", node: "m:src/commands/" })
      .then(() => {
        selected = true;
      });
    for (let i = 0; i < 40 && !selected; i++) {
      void controller.push();
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(selected).toBe(true);
    await select;
    expect((controller.last as { state: MapTabState }).state.selected).toBe("m:src/commands/");
    controller.dispose();
  });

  it("a merge draws the overlays again at once from the window's journal state, before any host call (P8)", async () => {
    const events: JournalEvent[] = [];
    const sessions: Session[] = [];
    const journalLocal = vi.fn(() => ({ sessions, episodes: [], events, decisions: [] }));
    // After the first state, every flow.graph read waits until the test lets it answer.
    let hold = false;
    const held: Array<() => void> = [];
    const graph = vi.fn(() =>
      hold
        ? new Promise<FlowGraph>((resolve) => held.push(() => resolve(makeGraph())))
        : Promise.resolve(makeGraph()),
    );
    // As in the real panel, the full read holds the window's journal state too.
    const journalData = vi.fn(async () => ({ ...journalLocal(), approvals: [], runs: [] }));
    const { controller, posted } = setup({ graph, journalLocal, journalData });
    await controller.receive({ type: "ready" });
    hold = true;
    const postsBefore = posted.length;
    expect(lastState(posted).overlays.editing).toEqual([]);

    sessions.push({ ...SESSION, id: 3, updated: NOW - 500, episodes: [7] });
    events.push(
      {
        ...EVENT,
        id: 40,
        seq: 40,
        session: 3,
        episode: 3,
        at: NOW - 900,
        kind: "prompt",
        files: [],
        detail: { kind: "prompt", text: "Cap", via: "agent-ui" },
      },
      {
        ...EVENT,
        id: 41,
        seq: 41,
        session: 3,
        episode: 3,
        at: NOW - 800,
        kind: "read",
        files: ["src/cli/main.ts"],
        detail: { kind: "read", paths: ["src/cli/main.ts"] },
      },
      {
        ...EVENT,
        id: 42,
        seq: 42,
        session: 3,
        episode: 3,
        at: NOW - 700,
        kind: "edit",
        files: ["src/commands/add.ts"],
        detail: { kind: "edit", path: "src/commands/add.ts", added: 1, removed: 0, version: 5 },
      },
    );
    controller.merged();
    // Posted in the same turn, while the host has not answered: no flow.graph, approval or Run read
    // stands between the merge and the rings.
    expect(posted.length).toBe(postsBefore + 1);
    const shown = lastState(posted);
    expect(shown.overlays.editing.map((e) => e.node)).toEqual(["m:src/commands/"]);
    expect(shown.overlays.path?.nodes).toEqual(["m:src/cli/", "m:src/commands/"]);
    expect((controller.last as { state: MapTabState }).state).toBe(shown);
    // The full build follows once the host answers and keeps the overlays.
    expect(held.length).toBeGreaterThan(0);
    hold = false;
    for (const release of held.splice(0)) release();
    await vi.advanceTimersByTimeAsync(0);
    expect(posted.length).toBeGreaterThan(postsBefore + 1);
    expect(lastState(posted).overlays.path?.nodes).toEqual(["m:src/cli/", "m:src/commands/"]);
    controller.dispose();
  });

  it("an editing ring leaves the map 10 s after its edit with no merge and no host call (section 12.7)", async () => {
    let clock = NOW;
    const sessions: Session[] = [{ ...SESSION, id: 3, updated: NOW - 9_000, episodes: [7] }];
    const events: JournalEvent[] = [
      {
        ...EVENT,
        id: 41,
        seq: 41,
        session: 3,
        episode: 3,
        at: NOW - 9_000,
        kind: "edit",
        files: ["src/commands/add.ts"],
        detail: { kind: "edit", path: "src/commands/add.ts", added: 1, removed: 0, version: 5 },
      },
    ];
    const journalLocal = vi.fn(() => ({ sessions, episodes: [], events, decisions: [] }));
    const journalData = vi.fn(async () => ({ ...journalLocal(), approvals: [], runs: [] }));
    let hold = false;
    const graph = vi.fn(() =>
      hold ? new Promise<FlowGraph>(() => undefined) : Promise.resolve(makeGraph()),
    );
    const { controller, posted } = setup({ graph, journalLocal, journalData, now: () => clock });
    await controller.receive({ type: "ready" });
    hold = true;
    expect(lastState(posted).overlays.editing.map((e) => e.node)).toEqual(["m:src/commands/"]);
    const posts = posted.length;
    clock += 999;
    await vi.advanceTimersByTimeAsync(999);
    expect(posted.length).toBe(posts);
    clock += 2;
    await vi.advanceTimersByTimeAsync(2);
    expect(posted.length).toBe(posts + 1);
    expect(lastState(posted).overlays.editing).toEqual([]);
    expect(lastState(posted).overlays.path?.nodes).toEqual(["m:src/commands/"]);
    // Nothing is left in the last 10 s: no timer runs on.
    clock += 60_000;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(posted.length).toBe(posts + 1);
    controller.dispose();
  });

  it("an edit that leaves its 10 s while the host is read draws no ring, on the tab or for good (P2-10)", async () => {
    let clock = NOW;
    const at = NOW - 9_900;
    const sessions: Session[] = [{ ...SESSION, id: 3, updated: at, episodes: [7] }];
    const events: JournalEvent[] = [
      {
        ...EVENT,
        id: 41,
        seq: 41,
        session: 3,
        episode: 3,
        at,
        kind: "edit",
        files: ["src/commands/add.ts"],
        detail: { kind: "edit", path: "src/commands/add.ts", added: 1, removed: 0, version: 5 },
      },
    ];
    const journalLocal = vi.fn(() => ({ sessions, episodes: [], events, decisions: [] }));
    const journalData = vi.fn(async () => ({ ...journalLocal(), approvals: [], runs: [] }));
    // The host takes 300 ms, in which the edit becomes older than 10 s.
    const graph = vi.fn(async () => {
      clock += 300;
      return makeGraph();
    });
    const { controller, posted } = setup({ graph, journalLocal, journalData, now: () => clock });
    await controller.receive({ type: "ready" });
    const state = lastState(posted);
    expect(state.overlays.editing).toEqual([]);
    expect(state.now).toBe(clock);

    // The same while the selected box is read, after the overlays' data came: the ring that is
    // drawn leaves by the clock of the state that drew it.
    events[0] = { ...events[0]!, at: clock - 9_900 };
    sessions[0] = { ...sessions[0]!, updated: clock - 9_900 };
    graph.mockImplementation(async () => makeGraph());
    vi.mocked(controller["env"].node).mockImplementation(async () => {
      clock += 300;
      return makeNodeDetail(makeNode({ id: "m:src/commands/", name: "commands" }));
    });
    await controller.receive({
      type: "mapSelect",
      host: "local",
      workspace: "w1",
      node: "m:src/commands/",
    });
    await vi.advanceTimersByTimeAsync(50);
    expect(lastState(posted).overlays.editing).toEqual([]);
    controller.dispose();
  });

  it("a ready from the webview while mapSelect reads flow.node leaves the selected state in last, not init", async () => {
    let releaseNode!: (r: FlowNodeResult) => void;
    let held = true;
    const nodeSpy = vi.fn(async ({ node }: { node: string }) => {
      const detail = makeNodeDetail(makeNode({ id: node, name: "commands", path: "src/commands" }));
      if (held) {
        held = false;
        return new Promise<FlowNodeResult>((resolve) => {
          releaseNode = resolve;
        });
      }
      return detail;
    });
    const { controller } = setup({ node: nodeSpy });
    await controller.receive({ type: "ready" });

    const select = controller.receive({
      type: "mapSelect",
      host: "local",
      workspace: "w1",
      node: "m:src/commands/",
    });
    // The webview (re)mounts and says ready while the selection waits on the host.
    const ready = controller.receive({ type: "ready" });
    expect(controller.last?.type).toBe("state");
    releaseNode(
      makeNodeDetail(makeNode({ id: "m:src/commands/", name: "commands", path: "src/commands" })),
    );
    await select;
    expect(controller.last?.type).toBe("state");
    expect((controller.last as { state: MapTabState }).state.selected).toBe("m:src/commands/");
    await ready;
    expect((controller.last as { state: MapTabState }).state.selected).toBe("m:src/commands/");
    // The selection came from the tab, so the repeated ready did not select it again.
    expect(
      nodeSpy.mock.calls.filter(([p]) => p.node === "m:src/commands/").length,
    ).toBeLessThanOrEqual(3);
  });

  it("preserves selection across a late duplicate ready message and out-of-order flow.node replies", async () => {
    let releaseSlowNode!: (r: FlowNodeResult) => void;
    const nodeSpy = vi.fn(async ({ node }: { node: string }) => {
      if (node === "m:src/cli/") {
        return new Promise<FlowNodeResult>((resolve) => {
          releaseSlowNode = resolve;
        });
      }
      return makeNodeDetail(makeNode({ id: node, name: "commands", path: "src/commands" }));
    });

    const { controller } = setup({ node: nodeSpy });
    await controller.receive({ type: "ready" });

    // Start a slow selection of cli, then supersede it with commands.
    const slowSelect = controller.receive({
      type: "mapSelect",
      host: "local",
      workspace: "w1",
      node: "m:src/cli/",
    });
    await controller.receive({
      type: "mapSelect",
      host: "local",
      workspace: "w1",
      node: "m:src/commands/",
    });
    releaseSlowNode(makeNodeDetail(makeNode({ id: "m:src/cli/", name: "cli", path: "src/cli" })));
    await slowSelect;

    expect(controller.last?.type).toBe("state");
    expect((controller.last as { state: MapTabState }).state.selected).toBe("m:src/commands/");
    expect((controller.last as { state: MapTabState }).state.node?.node.id).toBe("m:src/commands/");

    // A late duplicate `ready` from the mounting webview must not clobber `last` or selection.
    const readyDone = controller.receive({ type: "ready" });
    expect(controller.last?.type).toBe("state");
    await readyDone;
    expect(controller.last?.type).toBe("state");
    expect((controller.last as { state: MapTabState }).state.selected).toBe("m:src/commands/");
    expect((controller.last as { state: MapTabState }).state.node?.node.id).toBe("m:src/commands/");
  });
});

describe("the Project Map tab while the host is not running (section 6.10, G8-HOSTDOWN-1)", () => {
  const reach = {
    state: "unreachable" as const,
    since: NOW - 5_000,
    lastReached: NOW - 5_000,
    failure: null,
  };

  it("keeps the map it drew, as not current, asks the host nothing, and reads it again after", async () => {
    let down: typeof reach | undefined;
    const { env, posted, controller } = setup({ reach: () => down });
    await controller.receive({ type: "ready" });
    expect(lastState(posted).reach).toBeUndefined();
    const reads = vi.mocked(env.graph).mock.calls.length;
    down = reach;
    await controller.push();
    expect(lastState(posted).reach).toEqual(reach);
    expect(lastState(posted).graph?.nodes.length).toBeGreaterThan(0);
    expect(env.graph).toHaveBeenCalledTimes(reads);
    down = undefined;
    await controller.push();
    expect(lastState(posted).reach).toBeUndefined();
    expect(env.graph).toHaveBeenCalledTimes(reads + 1);
  });

  it("a tab of a folder outside the repository says so by its code (section 12.5)", async () => {
    const { posted, controller } = setup({
      graph: async () => {
        throw new Error("This folder is not part of the workspace.");
      },
    });
    await controller.receive({ type: "ready" });
    expect(posted.at(-1)).toMatchObject({
      type: "unavailable",
      reason: { code: "flow.folder.outside" },
    });
  });

  it("a tab that drew no map shows the host notice alone", async () => {
    const { posted, controller } = setup({ reach: () => reach });
    await controller.receive({ type: "ready" });
    expect(posted.at(-1)).toEqual({
      type: "unavailable",
      reason: {
        code: "common.host.notRunning",
        args: {},
        text: "The LEMON host is not running.",
      },
      reach,
    });
  });
});
