// The Project Map tab of a workspace of desktop (docs/extension.md section 15.4, RM18): the real
// MapPanels with a desktop that answers, does not answer, and answers again, and this computer's
// host beside it, which has a workspace of the same ID.
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Listener = (event: unknown) => void;
interface FakePanel {
  viewType: string;
  title: string;
  posts: { type: string; [key: string]: unknown }[];
  receive(message: unknown): void;
  close(): void;
}

const ui = vi.hoisted(() => ({
  panels: [] as unknown[],
  commands: [] as unknown[][],
  said: [] as string[],
  shown: [] as string[],
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  serializers: new Map<
    string,
    { deserializeWebviewPanel(panel: unknown, state: unknown): Promise<void> }
  >(),
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const none = { dispose() {} };
  const say = async (text: string) => {
    ui.said.push(text);
    return undefined;
  };
  return {
    ...actual,
    ViewColumn: { Active: -1 },
    commands: {
      registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
        ui.handlers.set(id, handler);
        return none;
      },
      executeCommand: async (id: string, ...args: unknown[]) => {
        ui.commands.push([id, ...args]);
        await ui.handlers.get(id)?.(...args);
      },
    },
    window: {
      ...actual.window,
      terminals: [],
      visibleTextEditors: [],
      activeTextEditor: undefined,
      onDidChangeActiveTextEditor: () => none,
      registerWebviewPanelSerializer: (type: string, serializer: never) => {
        ui.serializers.set(type, serializer);
        return none;
      },
      createWebviewPanel: (type: string, title: string) => fakePanel(type, title),
      showInformationMessage: say,
      showWarningMessage: say,
      showErrorMessage: say,
      showTextDocument: async (uri: vscode.Uri) => {
        ui.shown.push(uri.toString());
        return { document: { uri }, revealRange() {} };
      },
    },
    workspace: {
      onDidChangeConfiguration: () => none,
      onDidOpenTextDocument: () => none,
      onDidCloseTextDocument: () => none,
      registerTextDocumentContentProvider: () => none,
      openTextDocument: async (uri: vscode.Uri) => ({ uri, getText: () => "", lineCount: 1 }),
      getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
      textDocuments: [],
      workspaceFolders: [],
      // As Windows names it, the folder has a drive before it.
      getWorkspaceFolder: (uri: vscode.Uri) =>
        /^(\/?[A-Za-z]:)?\/here\/app(\/|$)/.test(uri.path) ? { uri } : undefined,
    },
  };
});

function fakePanel(viewType: string, title: string) {
  let gone = () => {};
  let message: Listener = () => {};
  const panel = {
    viewType,
    title,
    visible: true,
    active: true,
    posts: [] as unknown[],
    receive: (raw: unknown) => message(raw),
    close: () => gone(),
    reveal() {},
    onDidChangeViewState: () => ({ dispose() {} }),
    onDidDispose: (listener: () => void) => {
      gone = listener;
      return { dispose() {} };
    },
    dispose: () => gone(),
    webview: {
      options: {},
      html: "",
      cspSource: "vscode-webview:",
      asWebviewUri: (uri: unknown) => uri,
      onDidReceiveMessage: (listener: Listener) => {
        message = listener;
        return { dispose() {} };
      },
      postMessage: async (raw: unknown) => {
        panel.posts.push(raw);
        return true;
      },
    },
  };
  ui.panels.push(panel);
  return panel;
}

/** desktop: its link and its watch as the extension holds them, what it answers and was asked. */
const desktop = vi.hoisted(() => ({
  paired: true,
  state: "connected",
  waiting: false,
  seq: 5,
  workspaces: [] as { id: string; name: string; root: string; seq: number }[],
  calls: [] as [string, Record<string, unknown>][],
  answers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
  listeners: new Set<() => void>(),
}));

vi.mock("./remote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./remote")>();
  const { RemoteError } = await vi.importActual<typeof import("./remote/link")>("./remote/link");
  const remote = {
    id: "desktop",
    link: {
      methods: ["journal.file"],
      clockOffsetMs: 60_000,
      get state() {
        return desktop.state;
      },
    },
    watch: {
      get lastOf() {
        return { w1: desktop.seq };
      },
      get waiting() {
        return desktop.waiting;
      },
      sessions: new Map(),
    },
    workspaces: () => desktop.workspaces.map((workspace) => ({ host: "desktop", workspace })),
    workspace: (id: string) => desktop.workspaces.find((item) => item.id === id),
    kick() {},
    client: () => ({
      call: async (method: string, params: Record<string, unknown>) => {
        if (desktop.state !== "connected") throw new RemoteError("away", "desktop is away");
        desktop.calls.push([method, JSON.parse(JSON.stringify(params))]);
        const answer = desktop.answers[method];
        if (!answer) throw new Error(`no answer for ${method}`);
        return answer(params);
      },
    }),
  };
  return {
    ...actual,
    activeRemote: () => (desktop.paired ? remote : null),
    onDidChangeRemote: (listener: () => void) => {
      desktop.listeners.add(listener);
      return { dispose: () => desktop.listeners.delete(listener) };
    },
  };
});

import * as vscode from "vscode";
import { decision, episode, event, session } from "../test/fixtures";
import { VersionContent } from "./diff";
import type { Lemon } from "./extension";
import { L10n } from "./l10n";
import { MapPanels, registerMapPanel } from "./mapPanel";
import { registerRevert } from "./revert";
import type { FlowGraph, FlowNode } from "./shared/flow";
import type { MapTabState } from "./shared/messages";

const bundle = (language: string) =>
  Object.assign(
    {},
    ...["map", "remote", "changes", "editor", "common"].map((name) =>
      JSON.parse(
        readFileSync(join(process.cwd(), `extension/l10n/src/${name}.${language}.json`), "utf8"),
      ),
    ),
  ) as Record<string, string>;

const node = (path: string): FlowNode => ({
  id: `m:${path}/`,
  name: path.split("/").at(-1)!,
  path,
  level: "module",
  language: "ts",
  entry: null,
  face: null,
  files: 1,
  modules: 1,
  lines: 10,
  unresolved: 0,
  parent: null,
  openable: true,
  open: false,
  tests: null,
});
const graph = (...paths: string[]): FlowGraph => ({
  level: "module",
  revision: 1,
  nodes: paths.map(node),
  edges: [],
  entries: [],
  layers: {},
  clusters: [],
  excluded: { patterns: [], files: 0 },
  indexing: null,
  read: 1,
});

let here: { method: string; params: Record<string, unknown> }[] = [];
let localChanged = () => {};
let owner: MapPanels | null = null;
let disposables: vscode.Disposable[] = [];
let setting = "en";

function start(folder = "/here"): MapPanels {
  const none = { dispose() {} };
  const local = {
    id: "w1",
    folder: { name: "here", path: folder },
    checkout: { top: "/here", tree: "", inside: folder.slice("/here/".length) },
    workspace: { id: "w1", name: "here", root: "/here", seq: 1 },
    sessions: new Map(),
    episodes: new Map(),
    decisions: new Map(),
    events: [],
    episodeList: () => [],
    decisionList: () => [],
  };
  const lemon = {
    context: { extensionUri: { path: "/ext", toString: () => "/ext" }, extension: undefined },
    log: { line: () => undefined },
    openWindow: () => undefined,
    l10n: new L10n({
      displayLanguage: () => "en",
      setting: () => setting,
      bundle,
      catalog: () => ({}),
      loaded: () => undefined,
    }),
    service: {
      status: "connected",
      reason: "",
      lastReached: null,
      onDidChange: (listener: () => void) => {
        localChanged = listener;
        return none;
      },
      stateList: () => [local],
      stateByWorkspace: (id: string) => (id === "w1" ? local : undefined),
      get flow() {
        return this.client;
      },
      client: {
        call: async (method: string, params: Record<string, unknown>) => {
          here.push({ method, params });
          if (method === "flow.graph") return graph("src/here");
          if (method === "flow.node") {
            const id = String(params.node);
            return { node: { ...node("src/here"), id, level: "file", path: id.slice(2) } };
          }
          if (method === "changes.list")
            return {
              files: [
                {
                  path: "src/here/a.ts",
                  tree: "",
                  revertable: true,
                  edits: [
                    { actor: "codex", episode: 8, session: 4 },
                    { actor: "person", episode: 9, session: 1 },
                  ],
                },
              ],
            };
          return {};
        },
      },
    },
  } as unknown as Lemon;
  const content = new VersionContent(lemon);
  const registered = registerMapPanel(lemon);
  disposables = [content, ...registerRevert(lemon), ...registered.disposables];
  owner = registered.panels;
  return owner;
}

const maps = () => (ui.panels as FakePanel[]).filter((item) => item.viewType === "lemon.mapPanel");
const last = (panel: FakePanel) => panel.posts.at(-1)!;
const drawn = (panel: FakePanel) =>
  panel.posts.filter((item) => item.type === "state").at(-1)!.state as MapTabState;
const asked = (method: string) => desktop.calls.filter(([name]) => name === method);
const settle = () => vi.advanceTimersByTimeAsync(200);
function changed(state = desktop.state) {
  desktop.state = state;
  for (const listener of [...desktop.listeners]) listener();
}

/** The desktop map of `w1`, opened by `lemon.openMap` as another tab asks for it. */
async function open(): Promise<FakePanel> {
  start();
  await ui.handlers.get("lemon.openMap")!({ host: "desktop", workspace: "w1" });
  const panel = maps().at(-1)!;
  panel.receive({ type: "ready" });
  await settle();
  return panel;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  setting = "en";
  here = [];
  ui.panels = [];
  ui.commands = [];
  ui.said = [];
  ui.shown = [];
  ui.handlers.clear();
  ui.serializers.clear();
  desktop.paired = true;
  desktop.state = "connected";
  desktop.waiting = false;
  desktop.seq = 5;
  desktop.workspaces = [{ id: "w1", name: "there", root: "/there", seq: 5 }];
  desktop.calls = [];
  // desktop's clock is a minute ahead: 1 060 000 is now there.
  const edit = event({
    id: 5,
    seq: 5,
    workspace: "w1",
    session: 4,
    episode: 1,
    at: 1_058_000,
    kind: "edit",
    detail: { kind: "edit", path: "src/there/a.ts", version: 9, added: 1, removed: 0 } as never,
  });
  desktop.answers = {
    "flow.graph": () => graph("src/there"),
    "flow.node": ({ node: id }) => ({ node: { ...node("src/there"), id } }),
    "flow.find": () => ({ matches: [] }),
    "flow.refresh": () => ({ revision: 2, changed: 0, ms: 1 }),
    "journal.status": () => ({ seq: 5 }),
    "journal.sessions": () => ({
      sessions: [
        session({ id: 4, workspace: "w1", host: "local", state: "running", updated: 1_059_000 }),
      ],
    }),
    "journal.episodes": () => ({ episodes: [episode({ id: 1, workspace: "w1", session: 4 })] }),
    "journal.decisions": () => ({ decisions: [decision({ id: 5, workspace: "w1" })] }),
    "journal.since": ({ after }) => ({
      events: (after as number) < 5 ? [edit] : [],
      sessions: [],
      episodes: [],
      decisions: [],
      last: desktop.seq,
    }),
    "journal.decide": () => ({ decision: decision({ id: 5 }) }),
    "approval.list": () => ({ approvals: [] }),
    "coderun.list": () => ({ runs: [] }),
    "changes.list": () => ({
      files: [
        {
          path: "src/there/a.ts",
          tree: "",
          revertable: true,
          edits: [
            { actor: "codex", episode: 1, session: 4 },
            { actor: "claude-code", episode: 3, session: 4 },
            { actor: "person", episode: 7, session: 2 },
          ],
        },
      ],
    }),
  };
});

afterEach(() => {
  for (const item of disposables) item.dispose();
  desktop.listeners.clear();
  owner = null;
  vi.useRealTimers();
});

it("RM18 draws desktop's checkout from desktop alone, with what desktop's agents do in it", async () => {
  const panel = await open();
  expect(panel.title).toBe("Project Map · desktop");
  const state = drawn(panel);
  expect(state.host).toBe("desktop");
  expect(state.workspace).toMatchObject({ id: "w1", name: "there", root: "/there" });
  expect(state.graph.nodes.map((item) => item.path)).toEqual(["src/there"]);
  // The edit is two seconds old on desktop's clock, so it is an edit of now.
  expect(state.now).toBeGreaterThanOrEqual(1_060_000);
  expect(state.overlays.editing).toMatchObject([{ node: "m:src/there/", path: "src/there/a.ts" }]);
  expect(state.overlays.desktop).toMatchObject([{ node: "m:src/there/" }]);
  // A folder of this computer means nothing there, and this computer's host is not asked.
  expect(asked("flow.graph")[0]![1]).not.toHaveProperty("folder");
  expect(here).toEqual([]);
});

it("RM18 a workspace of the same ID on this computer keeps a tab of its own", async () => {
  const there = await open();
  await ui.handlers.get("lemon.openMap")!({ host: "local", workspace: "w1" });
  expect(maps()).toHaveLength(2);
  const mine = maps()[1]!;
  mine.receive({ type: "ready" });
  await settle();
  expect(mine.title).toBe("Project Map");
  expect(drawn(mine).graph.nodes[0]!.path).toBe("src/here");
  expect(drawn(there).graph.nodes[0]!.path).toBe("src/there");
  expect(owner!.has("w1")).toBe(true);
  expect(owner!.has("w1", "desktop")).toBe(true);
  // Opened again, each is the tab it was.
  await ui.handlers.get("lemon.openMap")!({ host: "desktop", workspace: "w1" });
  expect(maps()).toHaveLength(2);
  mine.close();
  expect(owner!.has("w1")).toBe(false);
  expect(owner!.has("w1", "desktop")).toBe(true);
});

it("RM18 reads the map again for an event of desktop, not for every wait or event of here", async () => {
  await open();
  const before = asked("flow.graph").length;
  // Every wait of the watch ends with a change of nothing, once a second.
  for (let i = 0; i < 20; i++) {
    changed();
    await vi.advanceTimersByTimeAsync(1000);
  }
  localChanged();
  await settle();
  expect(asked("flow.graph")).toHaveLength(before);
  desktop.seq = 6;
  changed();
  await settle();
  expect(asked("flow.graph")).toHaveLength(before + 1);
  // Only what is new is read of the journal.
  expect(asked("journal.sessions")).toHaveLength(1);
  expect(asked("journal.since").at(-1)![1]).toMatchObject({ after: 5 });
});

it("RM18 keeps the map while the link is down, sends nothing, and reads it again after", async () => {
  const panel = await open();
  const calls = desktop.calls.length;
  changed("reconnecting");
  await settle();
  const kept = drawn(panel);
  expect(kept.graph.nodes[0]!.path).toBe("src/there");
  expect(kept.notice).toMatchObject({ code: "map.notice.desktopDown" });
  expect(kept.reach).toBeUndefined();
  expect(kept.linkDown).toBe(true);
  const target = { kind: "file", path: "src/there/a.ts", tree: "" };
  panel.receive({ type: "revertPreview", host: "desktop", workspace: "w1", target });
  panel.receive({ type: "mapRefresh", host: "desktop", workspace: "w1" });
  await settle();
  expect(ui.said).toEqual([expect.stringContaining("desktop does not answer.")]);
  expect(desktop.calls).toHaveLength(calls);
  expect(here).toEqual([]);
  expect(drawn(panel).notice).toMatchObject({ code: "map.notice.desktopDown" });
  changed("connected");
  await settle();
  expect(drawn(panel).notice).toBeNull();
  expect(drawn(panel).linkDown).toBeUndefined();
  expect(desktop.calls.length).toBeGreaterThan(calls);
});

it("RM18 the link drops while the map is read: the map stays", async () => {
  const panel = await open();
  desktop.answers["flow.graph"] = () => {
    desktop.state = "reconnecting";
    throw new Error("the connection closed");
  };
  desktop.seq = 6;
  changed();
  await settle();
  expect(last(panel).type).toBe("state");
  expect(drawn(panel).notice).toMatchObject({ code: "map.notice.desktopDown" });
});

it("RM18 what the person opens in it opens from desktop", async () => {
  const panel = await open();
  const at = { host: "desktop", workspace: "w1" };
  const send = async (message: Record<string, unknown>) => {
    ui.commands = [];
    panel.receive({ ...at, ...message });
    await settle();
  };
  desktop.answers["journal.file"] = ({ path }) => ({
    path,
    tree: "",
    text: "x\n",
    hash: "h",
    size: 2,
  });
  await send({ type: "openFile", tree: "", path: "src/there/a.ts" });
  expect(ui.shown).toEqual(["lemon-version:///src/there/a.ts?ws=w1&v=now&side=after&host=desktop"]);
  desktop.answers["journal.version"] = ({ id }) => ({
    version: { id, path: "src/there/a.ts", tree: "" },
    text: "x\n",
    previous: "",
  });
  await send({ type: "showDiff", version: 9 });
  expect(asked("journal.version").at(-1)![1]).toEqual({ workspace: "w1", id: 9 });
  expect(ui.commands[0]![0]).toBe("vscode.diff");
  expect(String(ui.commands[0]![1])).toContain("host=desktop");
  await send({ type: "openTab", tab: "impact", paths: ["src/there"] });
  expect(ui.commands[0]).toMatchObject(["lemon.showImpact", { ...at, paths: ["src/there"] }]);
  await send({ type: "openTab", tab: "changes", scope: { paths: ["src/there"] } });
  expect(ui.commands[0]).toMatchObject(["lemon.openChanges", at]);
  await send({ type: "openTab", tab: "run", run: "r1" });
  expect(ui.commands[0]).toEqual(["lemon.openRun", { ...at, run: "r1" }]);
  await send({ type: "select", session: 4 });
  expect(ui.commands[0]).toEqual([
    "lemon.openSessionWindow",
    { selection: { host: "desktop", session: 4 } },
  ]);
  expect(here).toEqual([]);
});

it("RM18 its writes go to desktop, and what only desktop can do is said", async () => {
  const panel = await open();
  const at = { host: "desktop", workspace: "w1" };
  const send = async (message: Record<string, unknown>) => {
    panel.receive({ ...at, ...message });
    await settle();
  };
  await send({ type: "decide", action: "confirm", id: 5 });
  await send({ type: "decide", action: "replace", id: 5 });
  await send({ type: "decide", action: "retire", id: 5 });
  expect(ui.commands).toEqual([
    ["lemon.confirmDecision", { ...at, id: 5 }],
    ["lemon.replaceDecision", { ...at, id: 5 }],
  ]);
  await send({
    type: "revertPreview",
    target: { kind: "file", path: "src/there/a.ts", tree: "" },
  });
  // The newest edit of an agent on desktop says whose work is reverted: the preview names it.
  expect(asked("revert.preview").at(-1)![1]).toMatchObject({
    workspace: "w1",
    target: { kind: "file", episode: 3, path: "src/there/a.ts", tree: "" },
  });
  ui.said = [];
  await send({ type: "reveal", path: "src/there" });
  await send({ type: "mapEditExclude" });
  await send({ type: "runTests", commands: ["npm test"] });
  const texts = bundle("en");
  expect(ui.said).toEqual([
    texts["remote.revealOnDesktop"],
    texts["remote.excludeOnDesktop"],
    texts["remote.testsOnDesktop"],
  ]);
  expect(here).toEqual([]);
});

it("RM18 a restored tab is of the host it was of, and waits for the link", async () => {
  desktop.state = "connecting";
  desktop.waiting = true;
  desktop.workspaces = [];
  start();
  setting = "ko";
  const restore = ui.serializers.get("lemon.mapPanel")!;
  await restore.deserializeWebviewPanel(fakePanel("lemon.mapPanel", ""), {
    host: "desktop",
    workspace: "w1",
    level: "file",
  });
  const panel = maps()[0]!;
  panel.receive({ type: "ready" });
  await settle();
  expect(last(panel)).toMatchObject({
    type: "unavailable",
    reason: { code: "map.notice.desktopDown" },
  });
  desktop.workspaces = [{ id: "w1", name: "there", root: "/there", seq: 5 }];
  desktop.waiting = false;
  changed("connected");
  await settle();
  expect(drawn(panel).host).toBe("desktop");
  expect(asked("flow.graph")[0]![1]).toMatchObject({ workspace: "w1", level: "file" });
  // A state stored before tabs had a host is of this computer.
  await restore.deserializeWebviewPanel(fakePanel("lemon.mapPanel", ""), { workspace: "w1" });
  expect(owner!.has("w1")).toBe(true);
});

it("a map of this computer opens the session of an episode, and the newest edit of a file to revert", async () => {
  start();
  await ui.handlers.get("lemon.openMap")!({ workspace: "w1" });
  const panel = maps()[0]!;
  panel.receive({ type: "ready" });
  await settle();
  const at = { host: "local", workspace: "w1" };
  panel.receive({ type: "select", host: "local", session: 4 });
  panel.receive({ type: "decide", ...at, action: "confirm", id: 5 });
  await settle();
  expect(ui.commands).toEqual([
    ["lemon.openSessionWindow", { selection: { host: "local", session: 4 } }],
    ["lemon.confirmDecision", { ...at, id: 5 }],
  ]);
  panel.receive({
    type: "revertPreview",
    ...at,
    target: { kind: "file", path: "src/here/a.ts", tree: "" },
  });
  await settle();
  expect(here.find((call) => call.method === "revert.preview")?.params).toMatchObject({
    workspace: "w1",
    target: { kind: "file", episode: 8, path: "src/here/a.ts", tree: "" },
  });
  expect(ui.said).toEqual([]);
  expect(desktop.calls).toEqual([]);
});

it("a file with nothing of an agent to undo is refused with the sentence of Changes", async () => {
  const panel = await open();
  const target = { kind: "file", path: "src/there/a.ts", tree: "" };
  const refused = async (file: Record<string, unknown>) => {
    ui.said = [];
    desktop.answers["changes.list"] = () => ({ files: [{ ...target, revertable: true, ...file }] });
    panel.receive({ type: "revertPreview", host: "desktop", workspace: "w1", target });
    await settle();
    return ui.said;
  };
  const text = "This change left the file as it was before, so there is nothing to revert.";
  const nothing = { code: "changes.revertable.nothing", args: {}, text };
  const edits = [{ actor: "codex", episode: 1, session: 4 }];
  expect(await refused({ edits, revertable: nothing })).toEqual([text]);
  const mine = [{ actor: "person", episode: 7, session: 2 }];
  expect(await refused({ edits: mine })).toEqual([bundle("en")["changes.revert.noFile"]]);
  expect(asked("revert.preview")).toEqual([]);
});

it("Reveal shows a file outside the opened folder in the system's file manager, and says so", async () => {
  // The window is on /here/app, a folder of the repository /here: the map names files from /here.
  const show = async (path: string) => {
    here = [];
    panel.receive({ type: "mapSelect", host: "local", workspace: "w1", node: `f:${path}` });
    await settle();
    const { revealsIn } = drawn(panel);
    ui.commands = [];
    panel.receive({ type: "reveal", workspace: "w1", path });
    await settle();
    return [revealsIn, ...ui.commands.map(([id, uri]) => [id, String(uri)])];
  };
  start("/here/app");
  await ui.handlers.get("lemon.openMap")!({ workspace: "w1" });
  const panel = maps()[0]!;
  panel.receive({ type: "ready" });
  await settle();
  expect(drawn(panel).revealsIn).toBeUndefined();
  const uri = (path: string) => String(vscode.Uri.file(resolve(path)));
  expect(await show("app/src/a.ts")).toEqual([
    "explorer",
    ["revealInExplorer", uri("/here/app/src/a.ts")],
  ]);
  expect(await show("lib/b.ts")).toEqual(["system", ["revealFileInOS", uri("/here/lib/b.ts")]]);
  expect(await show("app")).toEqual(["explorer", ["revealInExplorer", uri("/here/app")]]);
  // Outside the repository nothing is shown at all.
  expect((await show("../other/c.ts")).slice(1)).toEqual([]);
});
