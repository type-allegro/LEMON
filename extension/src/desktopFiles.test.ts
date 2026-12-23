// Every place that opens a file, a version or an edit of desktop (docs/extension.md sections 6.8 and
// 6.9): the session window's timeline and approval card, the Changes and Impact tabs, and the lens
// and the hover card of a document of desktop. Each reads from desktop, never from this computer,
// whose workspaces, versions, events and decisions have numbers of their own.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ui = vi.hoisted(() => ({
  shown: [] as { uri: string; line: number | undefined }[],
  commands: [] as unknown[][],
  info: [] as string[],
  input: undefined as string | undefined,
  asked: [] as unknown[],
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  hover: undefined as undefined | { provideHover(doc: unknown, at: unknown): Promise<unknown> },
  lens: undefined as undefined | { provideCodeLenses(doc: unknown): Promise<unknown[]> },
  selectors: [] as unknown[],
  panels: [] as {
    send(message: unknown): Promise<void>;
    posted: { type: string; state?: unknown }[];
  }[],
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const none = { dispose() {} };
  return {
    ...actual,
    Hover: class {
      constructor(
        readonly contents: unknown,
        readonly range: unknown,
      ) {}
    },
    ViewColumn: { Active: -1, One: 1, Two: 2 },
    commands: {
      registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
        ui.handlers.set(id, handler);
        return none;
      },
      executeCommand: async (...args: unknown[]) => {
        ui.commands.push(args);
      },
    },
    languages: {
      registerCodeLensProvider: (selector: unknown, provider: typeof ui.lens) => {
        ui.selectors.push(selector);
        ui.lens = provider;
        return none;
      },
      registerHoverProvider: (selector: unknown, provider: typeof ui.hover) => {
        ui.selectors.push(selector);
        ui.hover = provider;
        return none;
      },
    },
    window: {
      ...actual.window,
      visibleTextEditors: [],
      activeTextEditor: undefined,
      terminals: [],
      tabGroups: { all: [] },
      onDidChangeVisibleTextEditors: () => none,
      onDidChangeActiveTextEditor: () => none,
      registerWebviewPanelSerializer: () => none,
      createTextEditorDecorationType: () => none,
      showTextDocument: async (
        uri: { toString(): string },
        options?: { selection?: { start: { line: number } } },
      ) => {
        ui.shown.push({ uri: uri.toString(), line: options?.selection?.start.line });
      },
      showInformationMessage: async (text: string) => {
        ui.info.push(text);
      },
      showWarningMessage: async (text: string) => {
        ui.info.push(text);
      },
      showInputBox: async (options: unknown) => {
        ui.asked.push(options);
        return ui.input;
      },
      showErrorMessage: async (text: string) => {
        ui.info.push(text);
      },
      createWebviewPanel: (_type: string, title: string) => {
        const listeners: ((message: unknown) => unknown)[] = [];
        const posted: { type: string; state?: unknown }[] = [];
        ui.panels.push({
          posted,
          send: async (message) => {
            for (const listener of listeners) await listener(message);
          },
        });
        return {
          title,
          visible: true,
          webview: {
            options: {},
            html: "",
            cspSource: "vscode-webview:",
            asWebviewUri: (uri: unknown) => uri,
            onDidReceiveMessage: (listener: (message: unknown) => unknown) => {
              listeners.push(listener);
              return none;
            },
            postMessage: async (message: { type: string }) => {
              posted.push(message);
              return true;
            },
          },
          reveal() {},
          onDidChangeViewState: () => none,
          onDidDispose: () => none,
          dispose() {},
        };
      },
    },
    workspace: {
      onDidChangeTextDocument: () => none,
      onDidOpenTextDocument: () => none,
      onDidSaveTextDocument: () => none,
      onDidCloseTextDocument: () => none,
      onDidChangeConfiguration: () => none,
      registerTextDocumentContentProvider: () => none,
      getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
      textDocuments: [],
    },
  };
});

const desktop = vi.hoisted(() => ({
  state: "connected",
  calls: [] as [string, Record<string, unknown>][],
  answers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
  last: 1,
  rows: [] as unknown[],
}));

vi.mock("./remote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./remote")>();
  const { RemoteError } = await vi.importActual<typeof import("./remote/link")>("./remote/link");
  const remote = {
    id: "desktop",
    link: {
      get state() {
        return desktop.state;
      },
      methods: ["journal.version", "journal.blame", "journal.file"],
    },
    watch: {
      get lastOf() {
        return { dw: desktop.last };
      },
      sessions: new Map(),
    },
    client: () => ({
      call: async (method: string, params: Record<string, unknown>) => {
        if (desktop.state !== "connected") throw new RemoteError("away", "desktop is away");
        desktop.calls.push([method, params]);
        const answer = desktop.answers[method];
        if (!answer) throw new Error(`no answer for ${method}`);
        return answer(params);
      },
    }),
    workspaces: () => [{ host: "desktop", workspace: { id: "dw" } }],
    workspace: (id: string) => ({ id, root: "/on/desktop" }),
    local: <T extends { host: string }>(record: T) => ({ ...record, host: "desktop" }),
    uncertain: () => null,
    rows: () => desktop.rows,
    view: () => ({ id: "desktop", label: "desktop", state: desktop.state }),
    kick() {},
  };
  return {
    ...actual,
    activeRemote: () => remote,
    onDidChangeRemote: () => ({ dispose() {} }),
  };
});

import * as vscode from "vscode";
import { blameRange, decision, episode, event, session } from "../test/fixtures";
import { Actions } from "./actions";
import { BlameManager } from "./blame";
import { ChangesPanels } from "./changes/changesPanel";
import { ImpactPanels } from "./changes/impactPanel";
import { registerCodeLens } from "./codelens";
import { VersionContent, versionUri } from "./diff";
import { desktopDetails, EditorFeatures } from "./editor";
import type { Lemon } from "./extension";
import { L10n } from "./l10n";
import { registerRevert, RevertPanels } from "./revert";
import { SessionWindow } from "./window";

const dir = join(process.cwd(), "extension/l10n/src");
const english = Object.assign(
  {},
  ...readdirSync(dir)
    .filter((name) => name.endsWith(".en.json"))
    .map((name) => JSON.parse(readFileSync(join(dir, name), "utf8"))),
) as Record<string, string>;

const local = { calls: [] as string[] };

function fakeLemon(): Lemon {
  const none = { dispose() {} };
  const asked = async (method: string) => {
    local.calls.push(method);
    throw new Error(`this computer's host was asked ${method}`);
  };
  const values = new Map<string, unknown>();
  const memento = {
    keys: () => [...values.keys()],
    get: (key: string, fallback?: unknown) => values.get(key) ?? fallback,
    update: async (key: string, value: unknown) => void values.set(key, value),
  };
  return {
    context: {
      extensionUri: vscode.Uri.file("/ext"),
      globalState: memento,
      workspaceState: memento,
      subscriptions: [],
    },
    log: { line: () => undefined },
    l10n: new L10n({
      displayLanguage: () => "en",
      setting: () => "en",
      bundle: () => english,
      catalog: () => ({}),
      loaded: () => undefined,
    }),
    service: {
      status: "connected",
      client: { call: asked },
      journal: { call: asked },
      stateList: () => [],
      stateByWorkspace: () => undefined,
      stateFor: () => undefined,
      findEvent: () => {
        local.calls.push("findEvent");
        return undefined;
      },
      onDidChange: () => none,
      pollNow: () => undefined,
      latency: { rendered: () => undefined },
    },
  } as unknown as Lemon;
}

const TEXT = "import x\nconst limit = 3;\n";
const AFTER = "lemon-version:///src/limit.ts?ws=dw&v=41&side=after&host=desktop";
const NOW = "lemon-version:///src/limit.ts?ws=dw&v=now&side=after&host=desktop";
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const methods = () => desktop.calls.map(([method]) => method);
const diffs = () =>
  ui.commands.filter(([id]) => id === "vscode.diff").map(([, , right]) => String(right));

let content: VersionContent;
let lemon: Lemon;

beforeEach(() => {
  ui.shown = [];
  ui.commands = [];
  ui.info = [];
  ui.asked = [];
  ui.input = undefined;
  ui.panels = [];
  ui.selectors = [];
  ui.handlers.clear();
  local.calls = [];
  desktop.state = "connected";
  desktop.calls = [];
  desktop.last = 1;
  desktop.rows = [];
  desktop.answers = {
    "journal.file": ({ path }) => ({ path, tree: "", text: TEXT, hash: "h", size: TEXT.length }),
    "journal.version": ({ id }) => ({
      version: { id, path: "src/limit.ts", tree: "" },
      text: TEXT,
      previous: "",
    }),
  };
  lemon = fakeLemon();
  content = new VersionContent(lemon);
});
afterEach(() => content.dispose());

describe("the session window's timeline and approval card on desktop", () => {
  function windowOf(actions?: Actions) {
    const win = new SessionWindow(lemon);
    const inner = win as unknown as {
      actions: unknown;
      remoteMessage(message: unknown): Promise<void>;
    };
    if (actions) inner.actions = actions;
    return inner;
  }
  const actions = () =>
    new Actions(
      lemon.context,
      lemon.service,
      {} as never,
      content,
      {} as never,
      {} as never,
      desktopDetails(),
    );

  it("opens a file of desktop as it is there now, at its line", async () => {
    const message = {
      type: "openFile",
      host: "desktop",
      workspace: "dw",
      tree: "",
      path: "src/limit.ts",
    };
    await windowOf().remoteMessage({ ...message, line: 2 });
    expect(ui.shown).toEqual([{ uri: NOW, line: 1 }]);
    expect(desktop.calls).toEqual([["journal.file", { workspace: "dw", path: "src/limit.ts" }]]);
    expect(local.calls).toEqual([]);
  });

  it("says why when desktop does not answer or refuses the path, and opens nothing", async () => {
    const message = { type: "openFile", host: "desktop", workspace: "dw", tree: "", path: "../x" };
    desktop.answers["journal.file"] = () => {
      throw new Error("outside the workspace");
    };
    await windowOf().remoteMessage(message);
    desktop.state = "lost";
    await windowOf().remoteMessage(message);
    expect(ui.shown).toEqual([]);
    expect(ui.info).toEqual([
      english["changes.error.openFile"],
      "desktop does not answer, so LEMON cannot open this file now.",
    ]);
  });

  it("opens the diff of a version of desktop", async () => {
    await windowOf(actions()).remoteMessage({
      type: "showDiff",
      host: "desktop",
      workspace: "dw",
      version: 41,
    });
    expect(diffs()).toEqual([AFTER]);
    expect(methods()).toEqual(["journal.version"]);
    expect(local.calls).toEqual([]);
  });

  it("opens no diff that shows a file as new when nobody knows what it was", async () => {
    const said = "LEMON did not record this file's content before the change, so there is no diff.";
    desktop.answers["journal.version"] = ({ id }) => ({
      version: { id, path: "src/limit.ts", tree: "" },
      text: TEXT,
      previous: null,
      ...(id === 41 ? { unrecorded: true } : {}),
    });
    const show = (version: number) =>
      windowOf(actions()).remoteMessage({
        type: "showDiff",
        host: "desktop",
        workspace: "dw",
        version,
      });
    await show(41);
    expect(diffs()).toEqual([]);
    expect(ui.info).toEqual([said]);
    // A tab VS Code opens again says it in the place of the text; the file itself stays as it is.
    const side = (version: number, name: "before" | "after") =>
      content.provideTextDocumentContent(
        versionUri("dw", version, name, "src/limit.ts", "desktop"),
      );
    expect(await side(41, "before")).toBe(said + "\n");
    expect(await side(41, "after")).toBe(TEXT);
    // The edit that made the file starts from nothing.
    await show(42);
    expect(diffs()).toHaveLength(1);
    expect(await side(42, "before")).toBe("");
  });

  it("reads the events of the followed desktop session while the window is closed, and nothing else", async () => {
    const followed = session({
      id: 4,
      host: "desktop",
      workspace: "dw",
      control: "driven",
      seq: 9,
    });
    desktop.rows = [{ host: "desktop", session: followed, pending: 0, group: "running" }];
    desktop.answers["journal.session"] = () => ({
      session: { ...followed, host: "local", seq: 21 },
      events: [event({ seq: 21, workspace: "dw", session: 4, kind: "edit" })],
      steps: [],
      episodes: [],
      approvals: [],
      questions: [],
      decisions: [],
    });
    const win = new SessionWindow(lemon);
    win.select({ host: "desktop", session: 4 });
    await win.refresh();
    expect(win.isOpen).toBe(false);
    expect(win.state.selected?.events.map(({ id }) => id)).toEqual([21]);
    expect(win.state.selected?.session.host).toBe("desktop");
    // No map is built for a page nobody sees.
    expect(methods()).toEqual(["journal.session"]);
    // A session that is not followed is not read over the link for a closed window.
    desktop.calls = [];
    desktop.rows = [
      {
        host: "desktop",
        session: { ...followed, id: 5, control: "observed" },
        pending: 0,
        group: "running",
      },
    ];
    win.select({ host: "desktop", session: 5 });
    await win.refresh();
    expect(methods()).toEqual([]);
    win.dispose();
  });

  it("sends Revert this edit with its host", async () => {
    const message = {
      type: "revertPreview",
      host: "desktop",
      workspace: "dw",
      target: { kind: "edit", event: 21 },
    };
    await windowOf().remoteMessage(message);
    expect(ui.commands).toEqual([["lemon.revertEdit", message]]);
  });
});

describe("lemon.revertEdit", () => {
  it.each([
    [
      "the timeline of desktop",
      { host: "desktop", target: { kind: "edit", event: 21 } },
      "desktop",
    ],
    [
      "the timeline of this computer",
      { host: "local", target: { kind: "edit", event: 21 } },
      "local",
    ],
    ["a lens of desktop", { host: "desktop", event: 21, path: "a.ts" }, "desktop"],
    ["a lens of this computer", { event: 21, path: "a.ts" }, undefined],
  ])("previews the edit that %s names, on its host", async (_where, arg, host) => {
    const open = vi.spyOn(RevertPanels.prototype, "open").mockResolvedValue(undefined as never);
    registerRevert(lemon, {} as never);
    await ui.handlers.get("lemon.revertEdit")!({ workspace: "dw", ...arg });
    expect(open).toHaveBeenCalledTimes(1);
    const said = JSON.stringify(open.mock.calls[0]);
    expect(said).toContain('{"kind":"edit","event":21}');
    expect(said.includes('"desktop"')).toBe(host === "desktop");
    expect(ui.info).toEqual([]);
    open.mockRestore();
  });
});

describe("the Changes and Impact tabs on desktop", () => {
  it("opens a file and a diff of the Changes tab from desktop, and a Run on its host", async () => {
    desktop.answers["changes.list"] = () => ({ files: [], scope: { session: 4 } });
    const panels = new ChangesPanels(lemon, { content } as never);
    panels.open({ host: "desktop", workspace: "dw", scope: { session: 4 } } as never);
    await settle();
    const panel = ui.panels[0]!;
    await panel.send({ type: "openFile", tree: "", path: "src/limit.ts", line: 2 });
    await panel.send({ type: "showDiff", version: 41 });
    await panel.send({ type: "openTab", tab: "run", run: "run-7" });
    await settle();
    expect(ui.shown).toEqual([{ uri: NOW, line: 1 }]);
    expect(diffs()).toEqual([AFTER]);
    expect(ui.commands).toContainEqual([
      "lemon.openRun",
      { host: "desktop", workspace: "dw", run: "run-7" },
    ]);
    expect(local.calls).toEqual([]);
  });

  it("opens a file of the Impact tab from desktop", async () => {
    desktop.answers["flow.impact"] = () => ({ files: [], modules: [], symbols: [] });
    const panels = new ImpactPanels(lemon, {} as never);
    panels.open({ host: "desktop", workspace: "dw", paths: ["src/limit.ts"] } as never);
    await settle();
    await ui.panels[0]!.send({ type: "openFile", tree: "", path: "src/limit.ts", line: 1 });
    await settle();
    expect(ui.shown).toEqual([{ uri: NOW, line: 0 }]);
    expect(local.calls).toEqual([]);
  });

  const map = () => ui.commands.filter(([id]) => id === "lemon.openMap").map(([, to]) => to);

  it("shows the map of the checkout the tab reads, on desktop and on this computer", async () => {
    desktop.answers["changes.list"] = () => ({ files: [], scope: { session: 4 } });
    desktop.answers["flow.impact"] = () => ({ files: [], modules: [], symbols: [] });
    const changes = new ChangesPanels(lemon, { content } as never);
    const impact = new ImpactPanels(lemon, {} as never);
    for (const [host, workspace] of [
      ["desktop", "dw"],
      ["local", "w1"],
    ]) {
      ui.panels = [];
      ui.commands = [];
      changes.open({ host, workspace, scope: { session: 4 } } as never);
      await settle();
      await impact.open({ host, workspace, paths: ["src/limit.ts"] } as never);
      await settle();
      for (const panel of ui.panels) await panel.send({ type: "openTab", host, tab: "map" });
      expect(map()).toEqual([
        { host, workspace },
        { host, workspace },
      ]);
    }
  });

  it("opens desktop's map from the map pane of the session window", async () => {
    const win = new SessionWindow(lemon) as unknown as {
      remoteMessage(message: unknown): Promise<void>;
    };
    await win.remoteMessage({ type: "openTab", host: "desktop", workspace: "dw", tab: "map" });
    expect(map()).toEqual([expect.objectContaining({ host: "desktop", workspace: "dw" })]);
  });

  it("a page that loads again while desktop is away gets the state with its writes off", async () => {
    const none = { files: 0, added: 0, removed: 0 };
    desktop.answers["changes.list"] = () => ({ files: [], groups: [], totals: none });
    desktop.answers["flow.impact"] = () => ({
      level: "file",
      start: { path: "src/limit.ts", symbol: null },
      files: [],
      modules: [],
      changedBy: [],
      episodes: [],
      decisions: [5],
    });
    new ChangesPanels(lemon, { content } as never).open({
      host: "desktop",
      workspace: "dw",
      scope: { session: 4 },
    } as never);
    await settle();
    await new ImpactPanels(lemon, {} as never).open({
      host: "desktop",
      workspace: "dw",
      paths: ["src/limit.ts"],
    } as never);
    await settle();
    desktop.state = "lost";
    for (const panel of ui.panels) {
      await panel.send({ type: "ready" });
      await settle();
      const state = panel.posted.filter(({ type }) => type === "state").at(-1);
      expect(state).toMatchObject({ state: { linkDown: true } });
    }
  });
});

describe("RM16 a decision goes to the host and the workspace of the page that shows it", () => {
  /** This computer and desktop both have an assumption 5, and two folders here have one. */
  function both() {
    const decided: [string, Record<string, unknown>][] = [];
    const states = ["w0", "w1"].map((id) => ({
      id,
      folder: { path: `/work/${id}` },
      workspace: { id, root: `/work/${id}` },
      decisions: new Map([[5, decision({ id: 5, workspace: id })]]),
      setDecision: () => undefined,
    }));
    const service = lemon.service as unknown as Record<string, unknown>;
    service.stateByWorkspace = (id: string) => states.find((state) => state.id === id);
    service.findDecision = (id: number) => ({
      state: states[0],
      decision: states[0]!.decisions.get(id),
    });
    service.journal = {
      call: async (method: string, params: Record<string, unknown>) => {
        decided.push([method, params]);
        return { decision: decision({ id: 5 }) };
      },
    };
    desktop.answers["journal.decide"] = () => ({ decision: decision({ id: 5, workspace: "dw" }) });
    desktop.answers["journal.decisions"] = () => ({
      decisions: [decision({ id: 5, workspace: "dw", key: "wait", value: "50" })],
    });
    const actions = new Actions(
      lemon.context,
      lemon.service,
      {} as never,
      content,
      {} as never,
      {} as never,
      desktopDetails(),
    );
    /** Runs the decision command a page sent, as the registered command does. */
    const run = async () => {
      for (const [id, arg] of ui.commands.splice(0)) {
        if (id === "lemon.confirmDecision") await actions.confirmDecision(arg);
        if (id === "lemon.replaceDecision") await actions.replaceDecision(arg);
      }
    };
    return { decided, actions, run };
  }
  const sent = () => desktop.calls.filter(([method]) => method === "journal.decide");

  async function impact(host: string, workspace: string) {
    desktop.answers["flow.impact"] = () => ({
      files: [],
      modules: [],
      symbols: [],
      decisions: [5],
    });
    await new ImpactPanels(lemon, {} as never).open({ host, workspace, paths: ["a.ts"] } as never);
    return ui.panels.at(-1)!;
  }

  it.each(["confirm", "replace"])("%s in an Impact tab", async (action) => {
    const { decided, run } = both();
    ui.input = "4";
    const there = await impact("desktop", "dw");
    await there.send({ type: "decide", host: "desktop", workspace: "dw", action, id: 5 });
    await settle();
    await run();
    const change = expect.any(String) as string;
    const value = action === "replace" ? { value: "4" } : {};
    expect(sent()).toEqual([
      ["journal.decide", { workspace: "dw", change, action, id: 5, ...value }],
    ]);
    expect(decided).toEqual([]);
    // The tab of this computer's second folder: its decision, not the first folder's.
    const here = await impact("local", "w1");
    await here.send({ type: "decide", host: "local", workspace: "w1", action, id: 5 });
    await settle();
    await run();
    expect(decided).toEqual([
      ["journal.decide", { workspace: "w1", change, action, id: 5, ...value }],
    ]);
    expect(sent()).toHaveLength(1);
  });

  it.each(["confirm", "replace"])("%s in the session window", async (action) => {
    const { decided, actions } = both();
    ui.input = "4";
    const win = new SessionWindow(lemon) as unknown as {
      actions: unknown;
      handle(message: unknown): Promise<void>;
    };
    win.actions = actions;
    await win.handle({ type: "decide", host: "desktop", workspace: "dw", action, id: 5 });
    expect(sent().map(([, params]) => params)).toEqual([
      expect.objectContaining({ workspace: "dw", action, id: 5 }),
    ]);
    expect(decided).toEqual([]);
    await win.handle({ type: "decide", host: "local", workspace: "w1", action, id: 5 });
    expect(decided.map(([, params]) => params)).toEqual([
      expect.objectContaining({ workspace: "w1", action, id: 5 }),
    ]);
    expect(sent()).toHaveLength(1);
  });

  it("asks for the new value with desktop's own key and value, and sends nothing when it stays", async () => {
    const { actions } = both();
    ui.input = "50";
    await actions.replaceDecision({ host: "desktop", workspace: "dw", id: 5 });
    expect(ui.asked).toEqual([expect.objectContaining({ title: "Change wait", value: "50" })]);
    expect(sent()).toEqual([]);
  });

  it("sends nothing while desktop does not answer, and says so", async () => {
    const { decided, actions } = both();
    desktop.state = "lost";
    await actions.confirmDecision({ host: "desktop", workspace: "dw", id: 5 });
    expect(desktop.calls).toEqual([]);
    expect(decided).toEqual([]);
    expect(ui.info).toEqual([english["remote.writesOff"]]);
  });

  it("says why when desktop's decision is not current any more", async () => {
    const { actions } = both();
    desktop.answers["journal.decide"] = () => {
      throw Object.assign(new Error("That decision is no longer current."), { kind: "stale" });
    };
    await actions.confirmDecision({ host: "desktop", workspace: "dw", id: 5 });
    expect(ui.info).toEqual([expect.stringContaining("not current any more")]);
  });

  it("still takes a number and an item of the DECISIONS view as this computer's", async () => {
    const { decided, actions } = both();
    await actions.confirmDecision(5);
    await actions.confirmDecision({ decisionId: 5 });
    expect(decided).toHaveLength(2);
    expect(desktop.calls).toEqual([]);
  });
});

describe("the lens and the hover card of a document of desktop", () => {
  const doc = (uri = versionUri("dw", 41, "after", "src/limit.ts", "desktop")) =>
    ({ uri, version: 1, lineCount: 3, isClosed: false, getText: () => TEXT }) as never;
  const outside = {
    event: null,
    session: null,
    episode: null,
    actor: null,
    at: null,
    exact: false,
    unattributed: true,
  };

  function editor(ranges = [blameRange({ start: 1, end: 2, event: 21, session: 4, episode: 6 })]) {
    desktop.answers["journal.blame"] = () => ({ ranges, known: true });
    desktop.answers["journal.episode"] = () => ({
      episode: episode({ id: 6, number: 9, workspace: "dw", session: 4, title: "Desktop task" }),
      session: session({ id: 4, workspace: "dw", title: "Desktop task" }),
      events: [event({ seq: 21, workspace: "dw", session: 4, episode: 6, kind: "edit" })],
      steps: [],
      versions: [],
      decisions: [decision({ id: 5, workspace: "dw", episode: 6, session: 4 })],
    });
    desktop.answers["journal.session"] = () => ({
      session: session({ id: 4, workspace: "dw", title: "Desktop task" }),
      steps: [],
      events: [],
      episodes: [],
      approvals: [],
      questions: [],
    });
    const blame = new BlameManager(lemon.service);
    const subscriptions = registerCodeLens(lemon);
    const features = new EditorFeatures(lemon.service, blame, desktopDetails(), desktopDetails());
    return {
      blame,
      dispose() {
        features.dispose();
        blame.dispose();
        for (const item of subscriptions) item.dispose();
      },
    };
  }
  const lenses = async (of = doc()) =>
    ((await ui.lens!.provideCodeLenses(of)) as vscode.CodeLens[]).map((lens) => lens.command!);

  it("asks desktop who wrote the lines, and names desktop in Diff and Revert this edit", async () => {
    const features = editor();
    const row = await lenses();
    expect(row.map((command) => command.title).slice(0, 3)).toEqual([
      "Why?",
      "Diff",
      "Revert this edit",
    ]);
    expect(row.at(-1)!.title).toContain("#9");
    const target = { host: "desktop", workspace: "dw", event: 21 };
    expect(row[1]!.arguments![0]).toMatchObject(target);
    expect(row[2]!.arguments![0]).toMatchObject(target);
    expect(row.at(-1)).toMatchObject({
      command: "lemon.openSessionWindow",
      arguments: [{ selection: { host: "desktop", session: 4 }, target: { event: 21 } }],
    });
    expect(methods()).toContain("journal.blame");
    expect(local.calls).toEqual([]);
    features.dispose();
  });

  it("reads an episode of desktop once until desktop has a newer event", async () => {
    const features = editor();
    await lenses();
    await lenses();
    const reads = () => methods().filter((method) => method === "journal.episode").length;
    expect(reads()).toBe(1);
    desktop.last = 2;
    await lenses();
    expect(reads()).toBe(2);
    features.dispose();
  });

  it("shows desktop's episode in the hover card, with links that name desktop", async () => {
    const features = editor();
    await features.blame.ensure(doc());
    const hover = (await ui.hover!.provideHover(doc(), new vscode.Position(0, 0))) as {
      contents: { value: string };
    };
    const card = decodeURIComponent(hover.contents.value);
    expect(card).toContain("Desktop task");
    expect(card).toContain("retry limit");
    expect(card).toContain(
      'command:lemon.confirmDecision?[{"host":"desktop","workspace":"dw","id":5}]',
    );
    expect(local.calls).toEqual([]);
    features.dispose();
  });

  it("offers no diff of Source Control for lines of desktop that LEMON did not see", async () => {
    const features = editor([blameRange({ start: 1, end: 2, ...outside } as never)]);
    const row = await lenses();
    expect(row).toHaveLength(1);
    expect(row[0]!.command).toBe("");
    features.dispose();
  });

  it("gives no lens to a version of this computer, to the text before an edit, or to a sentence", async () => {
    const features = editor();
    expect(await lenses(doc(versionUri("w1", 41, "after", "a.ts")))).toEqual([]);
    expect(await lenses(doc(versionUri("dw", 41, "before", "a.ts", "desktop")))).toEqual([]);
    const none = versionUri("dw", 0, "after", "a.ts", "desktop");
    await content.provideTextDocumentContent(none);
    expect(await lenses(doc(none))).toEqual([]);
    expect(methods()).not.toContain("journal.blame");
    features.dispose();
  });

  it("opens the diff of a lens of desktop from desktop's episode", async () => {
    desktop.answers["journal.episode"] = () => ({
      episode: episode({ id: 6, workspace: "dw", session: 4 }),
      session: session({ id: 4, workspace: "dw" }),
      events: [
        event({
          seq: 21,
          workspace: "dw",
          session: 4,
          episode: 6,
          kind: "edit",
          detail: { kind: "edit", path: "src/limit.ts", version: 41 } as never,
        }),
      ],
      steps: [],
      versions: [],
      decisions: [],
    });
    const actions = new Actions(
      lemon.context,
      lemon.service,
      {} as never,
      content,
      {} as never,
      {} as never,
      desktopDetails(),
    );
    const target = {
      host: "desktop",
      workspace: "dw",
      event: 21,
      episode: 6,
      path: "src/limit.ts",
    };
    await actions.showDiff(target);
    expect(diffs()).toEqual([AFTER]);
    expect(local.calls).toEqual([]);
  });
});
