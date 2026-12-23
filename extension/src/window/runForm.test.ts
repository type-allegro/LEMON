// The New Run form of the session window reaches the host (docs/extension.md sections 14.4, 14.7,
// 15.4 and 23): the window's state gives the form the verify command of each workspace, and the
// form's `newRun` message creates the Run on the host it names, through desktop for a desktop
// workspace, and only for a workspace the window lists.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import type { OpenedFolder } from "../paths";
import type { Language, Messages } from "../shared/l10n";
import type { SessionWindowState } from "../shared/messages";
import { POST_EVERY_MS } from "../watch";
import { registerWindow, SessionWindow } from "./index";
import { windowMessage } from "./messages";

const ui = vi.hoisted(() => ({
  error: [] as string[],
  warning: [] as string[],
  settings: {} as Record<string, unknown>,
  /** What the commands of the extension do, by their names. */
  commands: new Map<string, (arg?: unknown) => unknown>(),
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    window: {
      ...actual.window,
      showErrorMessage: async (text: string) => {
        ui.error.push(text);
        return undefined;
      },
      showWarningMessage: async (text: string) => {
        ui.warning.push(text);
        return undefined;
      },
      showInformationMessage: async () => undefined,
      registerWebviewPanelSerializer: () => ({ dispose() {} }),
    },
    commands: {
      getCommands: async () => [],
      executeCommand: async () => undefined,
      registerCommand: (name: string, run: (arg?: unknown) => unknown) => {
        ui.commands.set(name, run);
        return { dispose() {} };
      },
    },
    workspace: {
      onDidChangeConfiguration: () => ({ dispose() {} }),
      getConfiguration: () => ({ get: (key: string) => ui.settings[key] }),
      textDocuments: [],
      workspaceFolders: undefined,
    },
  };
});

type Answer = (method: string, params: Record<string, unknown>) => unknown;

/** desktop as the window sees it: its link, its workspace and the calls sent over it. */
const desktop = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  state: "connected",
  answer: null as Answer | null,
  sessions: [] as unknown[],
}));

vi.mock("../remote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../remote")>();
  const workspace = { id: "dw1", root: "/home/synthetic/expense-cli", name: "expense-cli", seq: 4 };
  const remote = {
    id: "desktop",
    fingerprint: "3F2A-9C11-77D0-1B4E",
    get link() {
      return { state: desktop.state };
    },
    client: () => ({
      call: async (method: string, params: Record<string, unknown>) => {
        desktop.calls.push([method, params]);
        return desktop.answer ? desktop.answer(method, params) : { id: "cr-desktop00000001" };
      },
    }),
    workspaces: () => [{ host: "desktop", workspace }],
    workspace: (id: string) => (id === workspace.id ? workspace : undefined),
    local: <T extends { host: string }>(record: T) => ({ ...record, host: "desktop" }),
    uncertain: () => null,
    kick() {},
    learn: (session: unknown) => desktop.sessions.push(session),
    rows: () =>
      desktop.sessions.map((session) => ({
        host: "desktop",
        session,
        pending: 0,
        group: "running",
      })),
    view: () => ({ id: "desktop", label: "desktop", state: desktop.state }),
    watch: { lastOf: {} },
  };
  return {
    ...actual,
    activeRemote: () => remote,
    onDidChangeRemote: () => ({ dispose() {} }),
    confirmDesktopStart: async () => true,
  };
});

const bundles = Object.fromEntries(
  (["en", "ko"] as const).map((language) => {
    const dir = join(process.cwd(), "extension/l10n/src");
    const files = readdirSync(dir).filter((name) => name.endsWith(`.${language}.json`));
    return [
      language,
      Object.assign({}, ...files.map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")))),
    ];
  }),
) as Record<Language, Messages>;

function memento(): vscode.Memento {
  const values = new Map<string, unknown>();
  return {
    keys: () => [...values.keys()],
    get: <T>(key: string, fallback?: T) => (values.has(key) ? (values.get(key) as T) : fallback),
    update: async (key: string, value: unknown) => {
      values.set(key, value);
    },
  } as vscode.Memento;
}

/** This computer's host: the calls it got. */
const local = {
  calls: [] as [string, Record<string, unknown>][],
  polls: 0,
  answer: null as Answer | null,
  /** The states the window sent its page. */
  shown: [] as SessionWindowState[],
};

let root = "";

function fakeLemon(opened: Partial<OpenedFolder> = {}): Lemon {
  const l10n = new L10n({
    displayLanguage: () => "en",
    setting: () => "en",
    bundle: (language) => bundles[language],
    catalog: () => ({}),
    loaded: () => undefined,
  });
  const workspace = { id: "w1", root, name: "expense-cli", seq: 9 };
  const state = {
    id: "w1",
    workspace,
    folder: { path: root, name: "expense-cli" },
    after: 0,
    sessions: new Map(),
    ...opened,
  };
  return {
    context: {
      extensionUri: vscode.Uri.file("/ext"),
      extensionPath: "/ext",
      globalState: memento(),
      workspaceState: memento(),
    },
    log: { line: () => undefined },
    l10n,
    service: {
      status: "connected",
      get flow() {
        return this.client;
      },
      client: {
        call: async (method: string, params: Record<string, unknown>) => {
          local.calls.push([method, params]);
          if (local.answer) return local.answer(method, params);
          return method === "coderun.start" ? { id: "cr-local000000000001" } : {};
        },
      },
      stateList: () => [state],
      stateByWorkspace: (id: string) => (id === "w1" ? state : undefined),
      onDidChange: () => ({ dispose() {} }),
      pollNow: () => {
        local.polls += 1;
      },
      latency: { rendered: () => undefined },
    },
  } as unknown as Lemon;
}

type Inner = { state: SessionWindowState; panel: unknown; ready: boolean; client: unknown };

const windows: SessionWindow[] = [];

/** An open, ready window whose state lists the workspace of this computer and desktop's. */
async function openWindow(opened: Partial<OpenedFolder> = {}) {
  const lemon = fakeLemon(opened);
  const win = registerWindow(lemon).window;
  windows.push(win);
  await win.refresh();
  const inner = win as unknown as Inner;
  const postMessage = async (message: { type: string; state?: SessionWindowState }) => {
    if (message.type === "state" && message.state) local.shown.push(message.state);
    return true;
  };
  inner.panel = { visible: false, webview: { postMessage }, dispose() {} };
  inner.ready = true;
  inner.client = lemon.service.client;
  return win;
}

const run = {
  type: "newRun",
  host: "local",
  workspace: "w1",
  task: "Accept dd.mm.yyyy dates",
  agents: [
    { tool: "codex", model: "gpt-5.5-codex" },
    { tool: "claude-code", extra: "Tests first." },
  ],
  verify: "npm test",
};

const starts = (calls: [string, Record<string, unknown>][]) =>
  calls.filter(([method]) => method === "coderun.start");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lemon-runform-"));
  writeFileSync(join(root, "package.json"), '{"scripts":{"test":"vitest run"}}');
  ui.error = [];
  ui.warning = [];
  ui.settings = {};
  desktop.calls = [];
  desktop.state = "connected";
  desktop.answer = null;
  desktop.sessions = [];
  local.calls = [];
  local.polls = 0;
  local.answer = null;
  local.shown = [];
});
afterEach(() => {
  for (const win of windows.splice(0)) win.dispose();
  rmSync(root, { recursive: true, force: true });
});

describe("the New Run form's state", () => {
  it("gives each workspace of this computer the verify command detected in its root", async () => {
    const win = await openWindow();
    expect(win.state.runVerify).toContainEqual({
      host: "local",
      workspace: "w1",
      command: "npm test",
    });
    // desktop's files are not here: desktop detects its command when the Run starts.
    expect(win.state.runVerify?.some((item) => item.host === "desktop")).toBe(false);
  });

  it("gives every workspace, desktop's too, the command of lemon.run.verifyCommand when it is set", async () => {
    ui.settings["run.verifyCommand"] = " make check ";
    const win = await openWindow();
    expect(win.state.runVerify).toEqual([
      { host: "local", workspace: "w1", command: "make check" },
      { host: "desktop", workspace: "dw1", command: "make check" },
    ]);
  });
});

describe("the newRun message", () => {
  it("is accepted with 1 to 6 agents of Claude Code or Codex and a task, and refused otherwise", () => {
    expect(windowMessage(run)).toEqual(run);
    for (const bad of [
      { ...run, host: "" },
      { ...run, workspace: "" },
      { ...run, task: "  " },
      { ...run, agents: [] },
      { ...run, agents: Array.from({ length: 7 }, () => ({ tool: "codex" })) },
      { ...run, agents: [{ tool: "cursor" }] },
      { ...run, verify: 3 },
    ])
      expect(windowMessage(bad), JSON.stringify(bad)).toBeNull();
  });

  it("creates the Run on this computer with every agent and the verify command", async () => {
    const win = await openWindow();
    await win.receive(run);
    expect(starts(local.calls)).toEqual([
      [
        "coderun.start",
        {
          workspace: "w1",
          task: run.task,
          agents: run.agents,
          verify: "npm test",
          command: expect.any(String),
        },
      ],
    ]);
    expect(local.polls).toBeGreaterThan(0);
    expect(desktop.calls).toEqual([]);
    expect(ui.error).toEqual([]);
  });

  it("creates a Run on desktop through desktop, for desktop's workspace", async () => {
    const win = await openWindow();
    await win.receive({ ...run, host: "desktop", workspace: "dw1", verify: "" });
    expect(starts(desktop.calls)).toEqual([
      [
        "coderun.start",
        { workspace: "dw1", task: run.task, agents: run.agents, command: expect.any(String) },
      ],
    ]);
    expect(starts(local.calls)).toEqual([]);
  });

  it("creates nothing for a workspace the window does not list on that host", async () => {
    const win = await openWindow();
    await win.receive({ ...run, workspace: "w2" });
    await win.receive({ ...run, workspace: "dw1" });
    await win.receive({ ...run, host: "desktop", workspace: "w1" });
    expect(starts(local.calls)).toEqual([]);
    expect(starts(desktop.calls)).toEqual([]);
  });

  it("creates nothing on desktop while its link is down, and says so", async () => {
    const win = await openWindow();
    desktop.state = "lost";
    await win.receive({ ...run, host: "desktop", workspace: "dw1" });
    expect(starts(desktop.calls)).toEqual([]);
    expect(ui.warning).toHaveLength(1);
  });
});

describe("the runReady message (sections 7.5 and 14.7)", () => {
  const NO_GIT = {
    code: "run.refused.notARepository",
    args: {},
    text: "This folder is not a git repository: a Run needs git.",
  };
  const ask = (host: string, workspace: string) => ({ type: "runReady", host, workspace });
  const asked = (calls: [string, Record<string, unknown>][]) =>
    calls.flatMap(([method, params]) => (method === "coderun.ready" ? [params] : []));
  /** This computer's host, with no session yet: the window reads its state from it. */
  const here: Answer = (method) => {
    if (method === "journal.sessions") return { sessions: [] };
    if (method === "coderun.ready") return { ready: true };
    throw new Error("not in this test");
  };
  beforeEach(() => {
    local.answer = here;
  });

  it("asks the host of the folder, and the state has its answer", async () => {
    desktop.answer = () => ({ ready: true });
    // No .git is in the folder: it may be inside a checkout, and its host knows.
    const win = await openWindow();
    await win.receive(ask("desktop", "dw1"));
    await win.receive(ask("local", "w1"));
    await win.refresh();
    expect(asked(desktop.calls)).toEqual([{ workspace: "dw1" }]);
    expect(asked(local.calls)).toEqual([{ workspace: "w1" }]);
    expect(win.state.runReady).toEqual([
      { host: "desktop", workspace: "dw1", answer: "yes" },
      { host: "local", workspace: "w1", answer: "yes" },
    ]);
  });

  it("says that it asks, then why no Run can start, and keeps that while it asks again", async () => {
    const waiting: ((answer: unknown) => void)[] = [];
    desktop.answer = () => new Promise((done) => waiting.push(done));
    const win = await openWindow();
    const answer = async () => {
      await win.refresh();
      return win.state.runReady?.map((item) => item.answer);
    };
    const first = win.receive(ask("desktop", "dw1"));
    expect(await answer()).toEqual(["asking"]);
    // One question at a time: the page may ask as often as it comes to the front.
    const again = win.receive(ask("desktop", "dw1"));
    expect(waiting).toHaveLength(1);
    waiting[0]!({ ready: false, refused: NO_GIT });
    await Promise.all([first, again]);
    expect(await answer()).toEqual([NO_GIT]);

    const later = win.receive(ask("desktop", "dw1"));
    expect(waiting).toHaveLength(2);
    expect(await answer()).toEqual([NO_GIT]);
    waiting[1]!({ ready: true });
    await later;
    expect(await answer()).toEqual(["yes"]);
  });

  it("leaves it to the start when the host does not know the question, and shows no error", async () => {
    desktop.answer = () => {
      throw new Error("Unsupported command");
    };
    const win = await openWindow();
    await win.receive(ask("desktop", "dw1"));
    await win.refresh();
    expect(win.state.runReady).toEqual([{ host: "desktop", workspace: "dw1", answer: "unknown" }]);
    expect([...ui.error, ...ui.warning]).toEqual([]);
  });

  it("asks nothing about a folder the window does not list on that host", async () => {
    const win = await openWindow();
    for (const bad of [ask("local", "dw1"), ask("desktop", "w1"), ask("desktop", "")])
      await win.receive(bad);
    expect(windowMessage(ask("desktop", ""))).toBeNull();
    expect(windowMessage(ask("", "w1"))).toBeNull();
    expect([...asked(local.calls), ...asked(desktop.calls)]).toEqual([]);
  });
});

describe("the folder a session starts in", () => {
  const start = (cwd: string) => ({
    type: "start",
    host: "local",
    workspace: "w1",
    tool: "codex",
    mode: "direct",
    prompt: "Round the total",
    tools: { edit: "ask", bash: "ask", web: "ask" },
    cwd,
  });

  it("is the opened folder, the top of its worktree or the workspace, and no other", async () => {
    const top = join(root, "..", "expense-cli-wt");
    const app = join(top, "app");
    const win = await openWindow({
      folder: { path: app },
      checkout: { top, tree: "../expense-cli-wt", inside: "app" },
    });
    for (const cwd of [app, top, root, join(top, "lib"), join(root, "app"), "/elsewhere"]) {
      expect(windowMessage(start(cwd)), cwd).not.toBeNull();
      await win.receive(start(cwd));
    }
    const sent = local.calls.filter(([method]) => method === "session.start");
    expect(sent.map(([, params]) => params.cwd)).toEqual([app, top, root]);
  });
});

describe("the session a Start made (section 6.5)", () => {
  const session = (id: number, host = "local") => ({
    id,
    host,
    workspace: host === "local" ? "w1" : "dw1",
    actor: "codex",
    tool: "codex",
    control: "driven",
    title: `Session ${id}`,
    state: id === 1 ? "ended" : "running",
    started: 1,
    updated: Date.now(),
    ended: id === 1 ? 2 : null,
    seq: id,
    tree: ".",
    usage: null,
    counts: { edits: 0, commands: 0, failures: 0 },
    now: null,
    process: null,
  });
  /** The host knows its sessions at once; the lists of the window hear of a new one later. */
  const answers =
    (host = "local"): Answer =>
    async (method, params) => {
      if (method === "journal.sessions") return { sessions: [session(1)] };
      if (method === "session.start") return { session: 2 };
      if (method !== "journal.session") throw new Error("not in this test");
      await new Promise((done) => setTimeout(done, 5));
      return {
        session: session(params.id as number, host),
        events: [],
        approvals: [],
        questions: [],
        episodes: [],
        decisions: [],
      };
    };
  const start = {
    type: "start",
    host: "local",
    workspace: "w1",
    tool: "codex",
    mode: "direct",
    prompt: "Round the total",
    tools: { edit: "ask", bash: "ask", web: "ask" },
  };
  const ids = () => local.shown.map((state) => state.selected?.session.id ?? null);

  it("follows the earlier session with no start page between them", async () => {
    local.answer = answers();
    const win = await openWindow();
    win.select({ host: "local", session: 1 });
    await win.refresh();
    expect(ids()).toEqual([1]);
    // The window reads a state all the time while agents work, also as the answer comes.
    const reading = win.refresh();
    await win.receive(start);
    await reading;
    await win.refresh();
    expect(ids()).not.toContain(null);
    expect(ids().at(-1)).toBe(2);
    expect(ui.error).toEqual([]);
  });

  it("follows it on desktop too, before desktop's first event of it came", async () => {
    local.answer = answers();
    desktop.answer = answers("desktop");
    const win = await openWindow();
    win.select({ host: "local", session: 1 });
    await win.refresh();
    await win.receive({ ...start, host: "desktop", workspace: "dw1" });
    await win.refresh();
    expect(ids()).not.toContain(null);
    expect(win.state.selected).toMatchObject({ host: "desktop", session: { id: 2 } });
  });

  const chosen = (session: number | null, host = "local") => ({ type: "select", host, session });
  /** `answers`, with each `session.start` answered when the test says so: 2, 3, … in their order. */
  const held = () => {
    const waiting: (() => void)[] = [];
    let next = 2;
    const answer =
      (host = "local"): Answer =>
      (method, params) => {
        if (method !== "session.start") return answers(host)(method, params);
        const session = next++;
        return new Promise((done) => waiting.push(() => done({ session })));
      };
    return { answer, waiting };
  };
  const calls = (method: string) => local.calls.filter(([name]) => name === method).length;

  it("names it by the Start in the state that shows it first, and in none before", async () => {
    local.answer = answers();
    const win = await openWindow();
    win.select({ host: "local", session: 1 });
    await win.refresh();
    await win.receive({ ...start, request: "r-start" });
    await win.refresh();
    const started = [{ id: "r-start", host: "local", session: 2 }];
    for (const state of local.shown)
      expect(state.composer.started).toEqual(
        state.selected?.session.id === 2 ? started : undefined,
      );
    expect(ids().at(-1)).toBe(2);
  });

  it.each(["local", "desktop"])(
    "leaves a session the person chose while Start was on its way, on %s",
    async (host) => {
      const { answer, waiting } = held();
      local.answer = host === "local" ? answer() : answers();
      desktop.answer = answer("desktop");
      const win = await openWindow();
      win.select({ host: "local", session: 1 });
      await win.refresh();
      (win as unknown as { remember(record: unknown): void }).remember(session(9));
      await win.refresh();
      const workspace = host === "local" ? "w1" : "dw1";
      const starting = win.receive({ ...start, host, workspace, request: "r-start" });
      await vi.waitFor(() => expect(waiting).toHaveLength(1), { interval: 1 });
      await win.receive(chosen(9));
      waiting[0]!();
      await starting;
      await win.refresh();
      expect(win.state.selected?.session.id).toBe(9);
      expect(ids()).not.toContain(2);
      // It is known all the same: its row is in the list, and the page has its name.
      expect(win.state.composer.started).toEqual([{ id: "r-start", host, session: 2 }]);
      expect(win.state.sessions.map((row) => `${row.host}:${row.session.id}`)).toContain(
        `${host}:2`,
      );
    },
  );

  it("leaves the choice made while the started session is read, also of the one on screen", async () => {
    local.answer = answers();
    const win = await openWindow();
    win.select({ host: "local", session: 1 });
    await win.refresh();
    const before = calls("journal.session");
    const starting = win.receive(start);
    await vi.waitFor(() => expect(calls("journal.session")).toBeGreaterThan(before), {
      interval: 1,
    });
    await win.receive(chosen(1));
    await starting;
    await win.refresh();
    expect(new Set(ids())).toEqual(new Set([1]));
  });

  it("follows the newer of two Starts, whichever is answered first", async () => {
    const { answer, waiting } = held();
    local.answer = answer();
    const win = await openWindow();
    win.select({ host: "local", session: 1 });
    await win.refresh();
    const both = [win.receive({ ...start, request: "a" }), win.receive({ ...start, request: "b" })];
    await vi.waitFor(() => expect(waiting).toHaveLength(2), { interval: 1 });
    waiting[1]!();
    await both[1];
    await win.refresh();
    waiting[0]!();
    await both[0];
    await win.refresh();
    expect(ids().at(-1)).toBe(3);
    expect(ids()).not.toContain(2);
  });

  it("shows no other session by itself while a task starts on the start page", async () => {
    const { answer, waiting } = held();
    local.answer = answer();
    const win = await openWindow();
    // Not the first run, whose page stays until a session starts.
    await win.onboarded();
    await win.refresh();
    const starting = win.receive(start);
    await vi.waitFor(() => expect(waiting).toHaveLength(1), { interval: 1 });
    // Another agent begins to work meanwhile.
    (win as unknown as { remember(record: unknown): void }).remember(session(9));
    await win.refresh();
    expect(win.state.selected).toBeNull();
    waiting[0]!();
    await starting;
    await win.refresh();
    expect(win.state.selected?.session.id).toBe(2);
    expect(ids()).not.toContain(9);
  });

  describe("asked before this computer's host has answered for the folder", () => {
    /** A window whose folder its host has not opened; `now` tells what the service knows since. */
    async function early(prepare: (win: SessionWindow) => Promise<void> = async () => undefined) {
      local.answer = answers();
      const win = await openWindow();
      await prepare(win);
      const { service } = (win as unknown as { lemon: Lemon }).lemon;
      const heard = new vscode.EventEmitter<void>();
      const [open] = service.stateList();
      const closed = { ...open, id: undefined, workspace: null };
      const now = (folders: unknown[], status = "connecting") => {
        Object.assign(service, {
          status,
          onDidChange: heard.event,
          stateList: () => folders,
          stateByWorkspace: (id: string) => folders.find((it) => (it as { id?: string }).id === id),
        });
        heard.fire();
      };
      now([closed]);
      const starting = win.receive({ ...start, workspace: null, request: "r-early" });
      await win.refresh();
      return { win, starting, now, open, closed };
    }
    const sent = () => local.calls.filter(([method]) => method === "session.start");
    const composer = (win: SessionWindow) => win.state.composer;

    it("is held as a Start under way, and goes once the folder is there", async () => {
      const { win, starting, now, open, closed } = await early();
      expect(composer(win).outbox).toMatchObject([{ id: "r-early", state: "sending" }]);
      // Something else changed: it still waits.
      now([closed]);
      await win.refresh();
      expect(sent()).toEqual([]);
      now([open], "connected");
      await starting;
      expect(sent()).toMatchObject([["session.start", { workspace: "w1", prompt: start.prompt }]]);
      await win.refresh();
      expect(win.state.selected?.session.id).toBe(2);
      expect(composer(win).outbox).toEqual([]);
      expect(composer(win).started).toEqual([{ id: "r-early", host: "local", session: 2 }]);
    });

    it("goes on after the person closed the window: closing its tab is no cancel (ADVICE-42)", async () => {
      /** A tab as VS Code has it: once closed, its page takes nothing and says so by throwing. */
      const tab = () => {
        const closed = new vscode.EventEmitter<void>();
        const states: SessionWindowState[] = [];
        let gone = false;
        const panel = {
          visible: true,
          webview: {
            cspSource: "vscode-webview:",
            asWebviewUri: (uri: unknown) => uri,
            onDidReceiveMessage: () => ({ dispose() {} }),
            postMessage: async (message: { type: string; state?: SessionWindowState }) => {
              if (gone) throw new Error("Webview is disposed");
              if (message.type === "state" && message.state) states.push(message.state);
              return true;
            },
          },
          onDidChangeViewState: () => ({ dispose() {} }),
          onDidDispose: closed.event,
          dispose() {
            gone = true;
            closed.fire();
          },
        };
        return { panel: panel as unknown as vscode.WebviewPanel, states };
      };
      const said: string[] = [];
      const page = tab();
      const show = async (win: SessionWindow, on: ReturnType<typeof tab>) => {
        win.adopt(on.panel);
        await win.receive({ type: "ready" });
      };
      const { win, starting, now, open, closed } = await early(async (made) => {
        const { lemon } = made as unknown as { lemon: Lemon };
        Object.assign(lemon.log, { line: (text: string) => said.push(text) });
        await show(made, page);
        said.length = 0;
      });
      expect(page.states.at(-1)!.composer.outbox).toMatchObject([
        { id: "r-early", state: "sending" },
      ]);

      win.close();
      const before = page.states.length;
      now([closed]);
      await win.refresh();
      expect(sent()).toEqual([]);

      now([open], "connected");
      await starting;
      await win.refresh();
      expect(sent()).toMatchObject([["session.start", { workspace: "w1", prompt: start.prompt }]]);
      expect(composer(win).outbox).toEqual([]);
      expect(page.states.length).toBe(before);
      expect([said, ui.error, ui.warning]).toEqual([[], [], []]);

      // Opened again, the window shows the session, and starts nothing a second time.
      const again = tab();
      await show(win, again);
      expect(again.states.at(-1)!.selected?.session.id).toBe(2);
      expect(again.states.at(-1)!.composer).toMatchObject({
        outbox: [],
        started: [{ id: "r-early", host: "local", session: 2 }],
      });
      expect(sent()).toHaveLength(1);
      expect(said).toEqual([]);
    });

    it.each([
      ["the host does not run", (closed: unknown) => [closed], "The LEMON host is not running."],
      ["the folder was closed", () => [], "This folder is no longer open in LEMON."],
    ])("comes back with the reason when %s", async (_, folders, reason) => {
      const { win, starting, now, closed } = await early();
      now(folders(closed), "unreachable");
      await starting;
      await win.refresh();
      expect(sent()).toEqual([]);
      expect(composer(win).outbox).toMatchObject([
        { id: "r-early", state: "returned", text: start.prompt, reason },
      ]);
    });

    it("comes back with the reason when the host never opens the folder", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const { win, starting } = await early();
        await vi.advanceTimersByTimeAsync(29_000);
        expect(composer(win).outbox).toMatchObject([{ state: "sending" }]);
        await vi.advanceTimersByTimeAsync(1100);
        await starting;
        await win.refresh();
        expect(composer(win).outbox).toMatchObject([
          {
            state: "returned",
            reason:
              "The LEMON host did not open this folder within 30 s. The LEMON output channel may say why.",
          },
        ]);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  // A reveal of the tab in front takes the focus out of its page, and a letter typed then is lost.
  it.each([
    ["ctrl+enter", "lemon.send", undefined, false],
    ["alt+p", "lemon.pauseSession", undefined, false],
    ["alt+p while paused", "lemon.continueSession", undefined, false],
    ["alt+x", "lemon.interruptSession", undefined, false],
    ["alt+up", "lemon.previousSession", undefined, false],
    ["alt+down", "lemon.nextSession", undefined, false],
    // These come from the lists beside the window too, and bring the focus to its page.
    ["New task", "lemon.newTask", undefined, true],
    ["F6", "lemon.nextArea", undefined, true],
    ["Pause of the list", "lemon.pauseSession", { row: 1 }, true],
    ["Stop of the list", "lemon.interruptSession", { row: 1 }, true],
    ["End session", "lemon.stopSession", undefined, true],
  ])("%s, %s with %o, reveals the tab in front: %s", async (_, name, arg, reveals) => {
    local.answer = answers();
    const win = await openWindow();
    const { panel } = win as unknown as { panel: { active: boolean } };
    const reveal = vi.fn();
    Object.assign(panel, { active: true, reveal });
    void ui.commands.get(name)!(arg);
    expect(reveal).toHaveBeenCalledTimes(reveals ? 1 : 0);
    // A tab that is behind comes forward with every one of them.
    reveal.mockClear();
    panel.active = false;
    void ui.commands.get(name)!(arg);
    expect(reveal).toHaveBeenCalled();
  });

  describe("while another session is chosen", () => {
    type Inner = {
      remember(record: unknown): void;
      actions: { startTools(): Promise<undefined> } | null;
      update: { poke(): void };
    };
    /**
     * A window that shows session 1, knows session 3 and has to read session 1 again. `read` has
     * what waits for the answer about a session: how long that takes is up to the test.
     */
    async function shown() {
      const read: { id: number; answer: () => void }[] = [];
      const now = answers();
      let held = false;
      local.answer = async (method, params) => {
        if (held && method === "journal.session")
          await new Promise<void>((answer) => read.push({ id: params.id as number, answer }));
        return now(method, params);
      };
      const win = await openWindow();
      win.select({ host: "local", session: 1 });
      await win.refresh();
      const inner = win as unknown as Inner;
      inner.remember(session(3));
      inner.remember({ ...session(1), seq: 9 });
      held = true;
      const asked = (id: number) =>
        vi.waitFor(
          () => {
            const found = read.find((item) => item.id === id);
            expect(found).toBeDefined();
            return found!;
          },
          { interval: 1 },
        );
      return { win, inner, asked };
    }

    it("does not send a state that was read for a session no longer chosen", async () => {
      const { win, asked } = await shown();
      const reading = win.refresh();
      const first = await asked(1);
      win.select({ host: "local", session: 3 });
      first.answer();
      (await asked(3)).answer();
      await reading;
      expect(ids()).toEqual([1, 3]);
    });

    it("does not wait for the answer about the one before", async () => {
      const { win, asked } = await shown();
      const reading = win.refresh();
      const first = await asked(1);
      win.select({ host: "local", session: 3 });
      (await asked(3)).answer();
      await reading;
      expect(ids()).toEqual([1, 3]);
      // It comes at last, and changes nothing.
      first.answer();
      await win.refresh();
      expect(ids()).toEqual([1, 3, 3]);
    });

    // The versions of the agents take long to read, as when a computer just started.
    it.each(["before", "after"])(
      "reads nothing more for a session no longer chosen: the next one does not wait, chosen %s the answer",
      async (when) => {
        const { win, inner, asked } = await shown();
        let versions = 0;
        inner.actions = {
          startTools: () =>
            versions++ === 0 ? new Promise(() => undefined) : Promise.resolve(undefined),
        };
        const reading = win.refresh();
        const first = await asked(1);
        if (when === "after") {
          first.answer();
          // The window has read the session, and waits for the versions alone.
          await new Promise((done) => setTimeout(done, 20));
        }
        win.select({ host: "local", session: 3 });
        if (when === "before") first.answer();
        (await asked(3)).answer();
        await reading;
        expect(ids()).toEqual([1, 3]);
      },
    );
  });

  describe("what asks for a state while one is read", () => {
    afterEach(() => void vi.useRealTimers());
    const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    /** A window of two sessions at rest, whose next read takes `ms`. */
    async function resting(ms: number) {
      vi.useFakeTimers();
      const now = answers();
      let slow = false;
      local.answer = async (method, params) => {
        if (slow && method === "journal.session") await new Promise((done) => setTimeout(done, ms));
        return now(method, params);
      };
      const win = await openWindow();
      const inner = win as unknown as { remember(record: unknown): void; update: { poke(): void } };
      inner.remember(session(3));
      win.select({ host: "local", session: 1 });
      await pass(1000);
      local.shown = [];
      slow = true;
      return { win, inner };
    }

    it("is in it when it came before the read: the same state is not read twice", async () => {
      const { win, inner } = await resting(2 * POST_EVERY_MS);
      inner.update.poke();
      await pass(10);
      local.shown = [];
      // So soon after the last one, the choice waits for its turn. Something else reads before.
      win.select({ host: "local", session: 3 });
      void win.refresh();
      await pass(1000);
      expect(ids()).toEqual([3]);
    });

    it("gets a state of its own when it came during the read", async () => {
      const { win, inner } = await resting(2 * POST_EVERY_MS);
      win.select({ host: "local", session: 3 });
      await pass(10);
      expect(ids()).toEqual([]);
      inner.remember(session(9));
      inner.update.poke();
      await pass(1000);
      const listed = local.shown.map(({ sessions }) =>
        sessions.some((row) => row.session.id === 9),
      );
      expect(ids()).toEqual([3, 3]);
      expect(listed).toEqual([false, true]);
    });
  });
});
