// The map page of the session window (docs/extension.md section 12.8): the map of the Project Map
// tab, for the workspace of the selected session with its agent path, on a controller of its own.
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import { MapPanels } from "../mapPanel";
import type { FlowGraph, FlowNode } from "../shared/flow";
import type { Episode, JournalEvent, Session } from "../shared/journal";
import type { MapTabState, SessionWindowState, ToWebview } from "../shared/messages";
import { SessionWindow } from "./index";
import { WindowMapPage, type MapPagePlace } from "./mapPage";
import { mapPageMessage, windowMessage } from "./messages";

interface FakePanel {
  type: string;
  posted: ToWebview[];
  send(message: unknown): Promise<void>;
  close(): void;
}
const ui = vi.hoisted(() => ({
  panels: [] as unknown[],
  commands: [] as unknown[][],
}));
const panels = () => ui.panels as FakePanel[];

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    window: {
      ...actual.window,
      createWebviewPanel: (type: string) => {
        const listeners: ((message: unknown) => unknown)[] = [];
        const disposed = new actual.EventEmitter<void>();
        const entry: FakePanel = {
          type,
          posted: [],
          send: async (message) => {
            for (const listener of listeners) await listener(message);
          },
          close: () => disposed.fire(),
        };
        ui.panels.push(entry);
        return {
          title: "",
          visible: true,
          active: true,
          webview: {
            options: {},
            html: "",
            cspSource: "vscode-webview:",
            asWebviewUri: (uri: unknown) => uri,
            onDidReceiveMessage: (listener: (message: unknown) => unknown) => {
              listeners.push(listener);
              return { dispose() {} };
            },
            postMessage: async (message: ToWebview) => {
              entry.posted.push(message);
              return true;
            },
          },
          iconPath: undefined,
          reveal() {},
          onDidChangeViewState: () => ({ dispose() {} }),
          onDidDispose: disposed.event,
          dispose: () => disposed.fire(),
        };
      },
      terminals: [],
      showErrorMessage: async () => undefined,
      tabGroups: { all: [] },
      activeTextEditor: undefined,
    },
    workspace: {
      onDidChangeConfiguration: () => ({ dispose() {} }),
      getConfiguration: () => ({ get: () => undefined }),
      getWorkspaceFolder: () => ({ index: 0 }),
      workspaceFolders: undefined,
      textDocuments: [],
    },
    commands: {
      executeCommand: async (...args: unknown[]) => void ui.commands.push(args),
      registerCommand: () => ({ dispose() {} }),
    },
    ViewColumn: { Active: -1, One: 1 },
  };
});

const node = (id: string, over: Partial<FlowNode> = {}): FlowNode =>
  ({
    id,
    level: id.startsWith("f:") ? "file" : "module",
    path: id.slice(2).replace(/\/$/, ""),
    name: id.slice(2).replace(/\/$/, "").split("/").pop()!,
    parent: null,
    files: 1,
    modules: 0,
    language: "ts",
    entry: null,
    face: null,
    open: false,
    unresolved: 0,
    ...over,
  }) as FlowNode;

/** Each workspace has two modules named after it, and one file in each. */
function graphOf(workspace: string, level: string): FlowGraph {
  const ids =
    level === "file"
      ? [`f:${workspace}/a/one.ts`, `f:${workspace}/b/two.ts`]
      : [`m:${workspace}/a/`, `m:${workspace}/b/`];
  return {
    level,
    nodes: ids.map((id) => node(id)),
    edges: [],
    layers: Object.fromEntries(ids.map((id, i) => [id, i])),
    clusters: [],
    indexing: null,
    revision: 1,
    read: 1,
    entries: [],
  } as unknown as FlowGraph;
}

const session = (id: number, workspace: string): Session =>
  ({
    id,
    seq: id,
    workspace,
    actor: "claude-code",
    tool: "claude-code",
    title: `Session ${id}`,
    state: "running",
    started: Date.now() - 60_000,
    updated: Date.now(),
    ended: null,
    host: "local",
    process: null,
    run: null,
    usage: null,
    episodes: [id],
    counts: { episodes: 1, prompts: 1, edits: 1, commands: 0, failures: 0 },
  }) as unknown as Session;

const episode = (id: number, workspace: string): Episode =>
  ({
    id,
    number: id,
    seq: id,
    workspace,
    session: id,
    state: "running",
    at: 1,
  }) as unknown as Episode;

const edit = (id: number, owner: number, workspace: string, path: string): JournalEvent =>
  ({
    id,
    seq: id,
    workspace,
    session: owner,
    episode: owner,
    at: Date.now() - 1000,
    actor: "claude-code",
    kind: "edit",
    summary: "",
    files: [path],
    detail: { kind: "edit", path, added: 3, removed: 1 },
  }) as unknown as JournalEvent;

const SESSIONS = [session(1, "shop"), session(2, "shop"), session(3, "bank")];
const EVENTS = [
  edit(11, 1, "shop", "shop/a/one.ts"),
  edit(12, 2, "shop", "shop/b/two.ts"),
  edit(13, 3, "bank", "bank/a/one.ts"),
];

function setup() {
  const changed = new vscode.EventEmitter<void>();
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const client = {
    call: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params });
      const workspace = String(params.workspace);
      const id = Number(params.id);
      if (method === "journal.sessions")
        return { sessions: SESSIONS.filter((s) => s.workspace === workspace) };
      if (method === "journal.session")
        return {
          session: SESSIONS.find((s) => s.id === id),
          episodes: [episode(id, workspace)],
          events: EVENTS.filter((e) => e.session === id && e.id < Number(params.before ?? Infinity))
            .sort((a, b) => a.id - b.id)
            .slice(-Number(params.limit)),
          decisions: [],
          steps: [],
          approvals: [],
          questions: [],
        };
      if (method === "flow.graph") return graphOf(workspace, String(params.level));
      if (method === "flow.node")
        return { node: node(String(params.node)), files: [], uses: [], usedBy: [] };
      if (method === "flow.find")
        return {
          matches: [
            {
              node: `f:${workspace}/b/two.ts`,
              path: `${workspace}/b/two.ts`,
              symbol: null,
              line: null,
            },
          ],
        };
      if (method === "flow.refresh") return { revision: 2, changed: 0, ms: 1 };
      throw new Error(`not in this test: ${method}`);
    },
    onState: () => undefined,
  };
  const states = ["shop", "bank"].map((id) => ({
    id,
    workspace: { id, root: `/tmp/${id}`, name: id, seq: 1 },
    folder: { path: `/tmp/${id}`, name: id },
    sessions: new Map(SESSIONS.filter((s) => s.workspace === id).map((s) => [s.id, s])),
    episodes: new Map(),
    // A workspace keeps its newest events alone (state.ts, MAX_EVENTS).
    events: EVENTS.filter((e) => e.workspace === id).slice(-100),
    after: 20,
    episodeList: () => SESSIONS.filter((s) => s.workspace === id).map((s) => episode(s.id, id)),
    decisionList: () => [],
  }));
  const service = {
    status: "connected",
    reason: "",
    client,
    flow: client,
    watchClient: null,
    onDidChange: changed.event,
    stateList: () => states,
    stateByWorkspace: (id: string) => states.find((s) => s.id === id),
    pollNow: () => undefined,
    latency: { rendered: () => undefined },
  };
  const values = new Map<string, unknown>([["lemon.firstRun", true]]);
  const memento = {
    keys: () => [...values.keys()],
    get: (key: string, fallback?: unknown) => (values.has(key) ? values.get(key) : fallback),
    update: async (key: string, value: unknown) => void values.set(key, value),
  };
  const lemon = {
    context: {
      extensionUri: vscode.Uri.file("/ext"),
      extension: { packageJSON: { contributes: { commands: [{ command: "lemon.refresh" }] } } },
      globalState: memento,
      workspaceState: memento,
    },
    log: { line: () => undefined, show: () => undefined },
    l10n: new L10n({
      displayLanguage: () => "en",
      setting: () => "en",
      bundle: () => ({}),
      catalog: () => ({}),
      loaded: () => undefined,
    }),
    service,
  } as unknown as Lemon;
  return { lemon, win: new SessionWindow(lemon), maps: new MapPanels(lemon), calls, states };
}

const shown = (type = "lemon.session") => {
  const posted = panels()
    .filter((p) => p.type === type)
    .at(-1)!.posted;
  return posted.filter((m) => m.type === "state").at(-1)!.state;
};
const page = () => (shown() as SessionWindowState).mapPage as MapTabState;
/**
 * A message as the page inside the window sends it (extension/webview/map/embedded.ts). The panel
 * does not wait for the window's answer, so the window is asked itself.
 */
const fromMap = (win: SessionWindow, message: Record<string, unknown>) =>
  win.receive({ page: "map", host: "local", workspace: "shop", ...message });
/** Until the state the controller read has reached the page. */
const until = async (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true));

async function openPage(selected = 1) {
  const made = setup();
  made.win.open({ selection: { host: "local", session: selected } });
  await panels()[0]!.send({ type: "ready" });
  await made.win.refresh();
  // `Alt+M`: the key is painted by the page, which this test does not have.
  void made.win.key("map");
  await until(() => made.win.mapPage.view !== null && page()?.workspace.id === "shop");
  await made.win.refresh();
  return made;
}

beforeEach(() => {
  ui.panels = [];
  ui.commands = [];
});

describe("the map page of the session window", () => {
  it("is made when the page is first shown, and dropped with the window", async () => {
    const { win, calls } = setup();
    win.open({ selection: { host: "local", session: 1 } });
    await panels()[0]!.send({ type: "ready" });
    await win.refresh();
    expect(win.mapPage.view).toBeNull();
    const before = calls.filter((c) => c.method === "flow.graph").length;
    void win.key("map");
    await until(() => win.mapPage.view !== null);
    expect(calls.filter((c) => c.method === "flow.graph").length).toBeGreaterThan(before);
    win.close();
    expect(win.mapPage.view).toBeNull();
  });

  it("changes its level, its marks and its window of time", async () => {
    const { win } = await openPage();
    expect(page().graph.level).toBe("module");
    await fromMap(win, { type: "mapLevel", level: "file" });
    expect(page().graph.level).toBe("file");
    await fromMap(win, { type: "mapOptions", checks: false, activity: "today" });
    expect(page().toggles).toEqual({ path: true, checks: false, decisions: true });
    expect(page().activity).toBe("today");
    expect(page().graph.level).toBe("file");
    win.close();
  });

  it("opens a box with its side panel, finds, reads again, and closes the panel", async () => {
    const { win, calls } = await openPage();
    await fromMap(win, { type: "mapSelect", node: "m:shop/a/" });
    expect(page().selected).toBe("m:shop/a/");
    expect(page().node?.node.id).toBe("m:shop/a/");
    await fromMap(win, { type: "mapFind", query: "two" });
    expect(page().find?.matches.map((m) => m.path)).toEqual(["shop/b/two.ts"]);
    await fromMap(win, { type: "mapRefresh" });
    expect(calls.map((c) => c.method)).toContain("flow.refresh");
    await fromMap(win, { type: "mapSelect", node: null });
    expect(page().node).toBeNull();
    win.close();
  });

  it("draws the selected session's path, and moves with the selection", async () => {
    const { win } = await openPage(1);
    expect(page().overlays.path).toMatchObject({ session: 1, nodes: ["m:shop/a/"] });
    // The other agent of the workspace shows its edit as in the tab; the path is the session's.
    expect(
      page()
        .overlays.editing.map((e) => e.node)
        .sort(),
    ).toEqual(["m:shop/a/", "m:shop/b/"]);
    await fromMap(win, { type: "mapSelect", node: "m:shop/a/" });

    win.select({ host: "local", session: 2 });
    await win.refresh();
    await until(() => page().overlays.path?.session === 2);
    expect(page().overlays.path?.nodes).toEqual(["m:shop/b/"]);
    await until(() => page().selected === null);

    win.select({ host: "local", session: 3 });
    await win.refresh();
    await until(() => page().workspace.id === "bank" && win.mapPage.view?.workspace.id === "bank");
    await until(() => page().overlays.path?.session === 3);
    expect(page().graph.nodes.map((n) => n.id)).toEqual(["m:bank/a/", "m:bank/b/"]);
    // A message still under way from the map of the last workspace changes nothing.
    await fromMap(win, { type: "mapSelect", workspace: "shop", node: "m:shop/a/" });
    expect(page().selected).toBeNull();
    win.close();
  });

  it("opens Impact, Changes and a file as the tab does", async () => {
    const { win } = await openPage();
    await fromMap(win, { type: "openTab", tab: "impact", paths: ["shop/a/one.ts"] });
    await fromMap(win, { type: "openTab", tab: "changes", scope: { paths: ["shop/a/one.ts"] } });
    await fromMap(win, { type: "showDiff", version: 4 });
    expect(ui.commands.map(([name]) => name)).toEqual([
      "lemon.showImpact",
      "lemon.openChanges",
      "lemon.showDiff",
    ]);
    win.close();
  });

  it("moves to the tab as it is: level, marks, window of time and box", async () => {
    const { win, maps } = await openPage();
    await fromMap(win, { type: "mapLevel", level: "file" });
    await fromMap(win, { type: "mapOptions", decisions: false, activity: "today" });
    await fromMap(win, { type: "mapSelect", node: "f:shop/b/two.ts" });
    const here = page();
    await fromMap(win, { type: "openTab", tab: "map", node: "f:shop/b/two.ts" });
    const tab = () => panels().find((p) => p.type === "lemon.mapPanel")!;
    await tab().send({ type: "ready" });
    const moved = () => shown("lemon.mapPanel") as MapTabState;
    await until(() => moved().node !== null);
    const { level } = moved().graph;
    expect({ level, ...pick(moved()) }).toEqual({ level: "file", ...pick(here) });

    // Moved again, the open tab shows what the page shows then.
    await fromMap(win, { type: "mapLevel", level: "module" });
    await fromMap(win, { type: "openTab", tab: "map" });
    await until(() => moved().graph.level === "module");
    expect(moved().selected).toBeNull();
    maps.dispose();
    win.close();
  });
});

describe("a session of more events than the window loads", () => {
  const HOUR = 3_600_000;
  /** Session 2 with its work under the telemetry of its agent, as a real Claude Code sends it. */
  const work = (): JournalEvent[] => {
    const ago = (event: JournalEvent, ms: number) => ({ ...event, at: Date.now() - ms });
    const noise = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) => ({
        ...edit(from + index, 2, "shop", ""),
        at: Date.now() - 40 * 60_000,
        files: [],
        detail: { kind: "telemetry" },
      })) as unknown as JournalEvent[];
    return [
      ago(edit(1000, 2, "shop", "shop/a/old.ts"), 72 * HOUR),
      ...noise(1001, 1500).map((event) => ago(event, 71 * HOUR)),
      ago(edit(3000, 2, "shop", "shop/a/one.ts"), 50 * 60_000),
      ...noise(3001, 1700),
      ago(edit(5000, 2, "shop", "shop/b/two.ts"), 60_000),
    ];
  };
  const added = (state: { overlays: MapTabState["overlays"] }, id: string) =>
    state.overlays.changed.find((item) => item.node === id)?.text.args.added;
  const read = (calls: { method: string; params: Record<string, unknown> }[]) =>
    calls.filter(({ method, params }) => method === "journal.session" && "before" in params);

  beforeEach(() => {
    const kept = EVENTS.splice(0, EVENTS.length, ...EVENTS.filter((e) => e.session !== 2));
    EVENTS.push(...work());
    return () => void EVENTS.splice(0, EVENTS.length, ...kept);
  });

  it("has the path and the changes of the whole hour on both maps, and its timeline as loaded", async () => {
    const { win, calls } = await openPage(2);
    await until(() => page().overlays.path?.nodes.length === 2);
    const { miniMap, selected } = shown() as SessionWindowState;
    expect(page().overlays.path?.nodes).toEqual(["m:shop/a/", "m:shop/b/"]);
    expect(miniMap?.overlays.path?.nodes).toEqual(["m:shop/a/", "m:shop/b/"]);
    expect(added(page(), "m:shop/a/")).toBe(3);
    expect(added(miniMap!, "m:shop/a/")).toBe(3);
    expect(selected?.events).toHaveLength(500);
    expect(selected?.hasEarlier).toBe(true);
    // Read once, back to the hour and not to the start of the session.
    expect(read(calls).map(({ params }) => params.before)).toEqual([4202, 3202]);
    await win.refresh();
    await win.refresh();
    expect(read(calls)).toHaveLength(2);
    win.close();
  });

  it("reads as far back as the activity chosen in the page", async () => {
    const { win } = await openPage(2);
    await until(() => added(page(), "m:shop/a/") === 3);
    await fromMap(win, { type: "mapOptions", activity: "week" });
    await until(() => added(page(), "m:shop/a/") === 6);
    // The rail keeps to the last hour.
    expect(added((shown() as SessionWindowState).miniMap!, "m:shop/a/")).toBe(3);
    win.close();
  });

  it("asks again with the next change when the host gave no answer", async () => {
    const made = setup();
    const { win, states } = made;
    const call = made.lemon.service.client!.call as unknown as (
      method: string,
      params: Record<string, unknown>,
    ) => Promise<unknown>;
    let down = true;
    let failed = 0;
    Object.assign(made.lemon.service.client!, {
      call: async (method: string, params: Record<string, unknown>) => {
        if (down && method === "journal.session" && "before" in params) {
          failed += 1;
          throw new Error("no answer");
        }
        return call(method, params);
      },
    });
    win.open({ selection: { host: "local", session: 2 } });
    await panels()[0]!.send({ type: "ready" });
    await win.refresh();
    await until(() => failed === 1);
    await win.refresh();
    expect(failed).toBe(1);
    const nodes = () => (shown() as SessionWindowState).miniMap?.overlays.path?.nodes;
    expect(nodes()).toEqual(["m:shop/b/"]);

    down = false;
    EVENTS.push(edit(5001, 2, "shop", "shop/b/two.ts"));
    const row = states[0]!.sessions.get(2)!;
    states[0]!.sessions.set(2, { ...row, seq: 5001 });
    await win.refresh();
    await until(() => nodes()?.length === 2);
    win.close();
  });
});

describe("the map page while it is closed, and of desktop", () => {
  it("reads nothing after the person went back, and is current when it opens again", async () => {
    const { win, calls, states } = await openPage();
    const graphs = () => calls.filter((c) => c.method === "flow.graph" && c.params.folder).length;
    await win.receive({ type: "mapPageClosed" });
    expect(win.mapPage.view).toBeNull();
    const before = graphs();
    states[0]!.after = 21;
    await win.refresh();
    await win.refresh();
    expect(graphs()).toBe(before);
    void win.key("map");
    await until(() => win.mapPage.view !== null && graphs() > before);
    win.close();
  });

  it("shows desktop's map for a session of desktop, and lets go of it with the session", async () => {
    const { lemon, win, maps } = setup();
    const made: string[] = [];
    let gone = 0;
    const local = maps.source.bind(maps);
    vi.spyOn(maps, "source").mockImplementation((workspace, post, host = "local") => {
      made.push(host);
      const { env } = local(workspace, post);
      return { env: { ...env, host }, dispose: () => void gone++ };
    });
    const opened = vi.spyOn(maps, "open").mockReturnValue(true);
    let state: MapTabState | null = null;
    const page = new WindowMapPage(lemon, () => undefined);
    const place = (over: Partial<MapPagePlace>): MapPagePlace => ({
      host: "desktop",
      workspace: "shop",
      session: 9,
      detail: {
        session: { ...session(9, "shop"), host: undefined },
        episodes: [episode(9, "shop")],
        events: [edit(90, 9, "shop", "shop/b/two.ts")],
      } as unknown as MapPagePlace["detail"],
      after: 1,
      down: false,
      ...over,
    });
    expect(page.sync(place({}))).toBeNull();
    page.show();
    await vi.waitFor(() => {
      state = page.sync(place({}));
      expect(state).not.toBeNull();
    });
    expect(state!.host).toBe("desktop");
    expect(state!.overlays.path).toMatchObject({ session: 9, nodes: ["m:shop/b/"] });
    // The marks of a session of desktop say so, as in the tab of desktop's map.
    expect(state!.overlays.desktop.map((mark) => mark.node)).toEqual(["m:shop/b/"]);
    await page.receive({ type: "mapLevel", level: "file" });
    await page.receive({ type: "openTab", tab: "map", host: "desktop", workspace: "shop" });
    expect(opened.mock.lastCall![0]).toMatchObject({ host: "desktop", workspace: "shop" });
    expect(opened.mock.lastCall![0]!.view).toMatchObject({ level: "file" });

    // The same workspace ID on this computer is another map.
    page.sync(place({ host: "local", session: 1, detail: null }));
    expect(made).toEqual(["desktop", "local"]);
    expect(gone).toBe(1);
    page.dispose();
    expect(gone).toBe(2);
    win.dispose();
  });
});

const pick = ({ toggles, activity, selected }: MapTabState) => ({ toggles, activity, selected });

describe("the messages of the map page", () => {
  it("are checked as the tab's, and only where the page marks them", () => {
    const level = { type: "mapLevel", level: "file" };
    expect(mapPageMessage({ page: "map", ...level })).toEqual(level);
    expect(mapPageMessage(level)).toBeNull();
    expect(mapPageMessage({ page: "map", type: "mapLevel", level: "all" })).toBeNull();
    expect(
      mapPageMessage({ page: "map", type: "send", host: "local", session: 1, text: "x" }),
    ).toBeNull();
    // The window's own page is refused what only the map may ask.
    expect(windowMessage(level)).toBeNull();
    expect(
      windowMessage({ type: "runTests", host: "local", workspace: "shop", commands: ["x"] }),
    ).toBeNull();
  });
});
