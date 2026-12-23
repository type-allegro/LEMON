// A key of the session window belongs to the window it opened (docs/extension.md sections 5.5 and
// 6.1): `key()` opens the window and the key waits for that window's page. A window closed before
// its page loaded takes its waiting keys with it, so the next window neither runs a key it was never
// given nor waits for that key's echo before it counts as painted. The plain run of the real VS Code
// suite once failed TC7 so: W19 ran lemon.newTask while the window it had just opened was still
// loading, the Project Map came to the front, the page never loaded, and the next window got that
// key before its page listened, so painted() waited for an echo no page would send.
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import type { ToWebview } from "../shared/messages";
import { SessionWindow } from "./index";

const ui = vi.hoisted(() => ({
  panels: [] as {
    posted: unknown[];
    send: (message: unknown) => Promise<void>;
    dispose: () => void;
    view: (event: { webviewPanel: { visible: boolean } }) => void;
  }[],
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    window: {
      ...actual.window,
      createWebviewPanel: () => {
        const listeners: ((message: unknown) => unknown)[] = [];
        const disposed = new actual.EventEmitter<void>();
        const entry = {
          posted: [] as unknown[],
          send: async (message: unknown) => {
            for (const listener of listeners) await listener(message);
          },
          dispose: () => disposed.fire(),
          view: (_: { webviewPanel: { visible: boolean } }) => {},
        };
        ui.panels.push(entry);
        return {
          title: "",
          visible: true,
          webview: {
            options: {},
            html: "",
            cspSource: "vscode-webview:",
            asWebviewUri: (uri: unknown) => uri,
            onDidReceiveMessage: (listener: (message: unknown) => unknown) => {
              listeners.push(listener);
              return { dispose() {} };
            },
            postMessage: async (message: unknown) => {
              entry.posted.push(message);
              return true;
            },
          },
          iconPath: undefined,
          reveal() {},
          onDidChangeViewState: (listener: typeof entry.view) => {
            entry.view = listener;
            return { dispose() {} };
          },
          onDidDispose: disposed.event,
          dispose: entry.dispose,
        };
      },
      showErrorMessage: async () => undefined,
      tabGroups: { all: [] },
      activeTextEditor: undefined,
    },
    workspace: {
      onDidChangeConfiguration: () => ({ dispose() {} }),
      getConfiguration: () => ({ get: () => undefined }),
      workspaceFolders: undefined,
      textDocuments: [],
    },
    commands: {
      executeCommand: async () => undefined,
      registerCommand: () => ({ dispose() {} }),
    },
    ViewColumn: { Active: -1, One: 1 },
  };
});

const WORKSPACE = { id: "ws-1", root: "/tmp/shop-api", name: "shop-api", seq: 1 };

function setup() {
  const changed = new vscode.EventEmitter<void>();
  const workspaceState = {
    id: "ws-1",
    workspace: WORKSPACE,
    folder: { path: WORKSPACE.root, name: WORKSPACE.name },
    sessions: new Map(),
    episodes: new Map(),
    events: [],
    after: 0,
    episodeList: () => [],
    decisionList: () => [],
  };
  const service = {
    status: "connected",
    reason: "",
    client: {
      call: async (method: string) => {
        if (method === "journal.sessions") return { sessions: [] };
        throw new Error(`not in this test: ${method}`);
      },
      onState: () => undefined,
    },
    get flow() {
      return this.client;
    },
    watchClient: null,
    onDidChange: changed.event,
    stateList: () => [workspaceState],
    stateByWorkspace: (id: string) => (id === "ws-1" ? workspaceState : undefined),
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
  return new SessionWindow(lemon);
}

const posted = (index: number) => ui.panels[index]!.posted as ToWebview[];
const keys = (index: number) => posted(index).filter((message) => message.type === "key");
const newestRev = (index: number) => {
  const state = posted(index)
    .filter((message) => message.type === "state")
    .at(-1);
  if (state?.type !== "state") throw new Error(`panel ${index} was posted no state`);
  return state.rev;
};

/** `promise`, or a failure naming `what` once `ms` passed: painted() itself waits 8 s. */
function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} still waiting after ${ms} ms`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

beforeEach(() => {
  ui.panels = [];
});

describe("the keys of the session window", () => {
  it("go to the page of the window that key() opened once it is ready", async () => {
    const win = setup();
    await win.key("newTask");
    expect(ui.panels).toHaveLength(1);
    expect(keys(0)).toEqual([]);

    await ui.panels[0]!.send({ type: "ready" });
    await win.refresh();
    expect(keys(0)).toEqual([{ type: "key", command: "newTask", echo: 1 }]);
    // The key comes right after the first state, before the page rendered it: the page keeps it
    // until it listens (../../webview/session/keys.test.tsx).
    expect(posted(0).map((message) => message.type)).toEqual(["init", "state", "key"]);
  });

  it("leave with a window closed before its page loaded: the next window gets none and paints", async () => {
    const win = setup();
    win.open();
    // lemon.newTask while the window's page is still loading: the key waits for that page.
    await win.key("newTask");
    // Another tab comes to the front and the window is closed before its page ever loaded.
    win.close();
    expect(win.isOpen).toBe(false);

    win.open();
    expect(ui.panels).toHaveLength(2);
    await ui.panels[1]!.send({ type: "ready" });
    await win.refresh();

    // The new page acknowledges the newest state it was sent, with no key: that is the frame.
    const painted = win.painted();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await ui.panels[1]!.send({
      type: "rendered",
      last: 0,
      at: Date.now(),
      rev: newestRev(1),
      echo: 0,
      mode: "newTask",
    });
    await expect(within(painted, 1000, "painted()")).resolves.toBeGreaterThan(0);
    expect(keys(1)).toEqual([]);
  });

  it("are painted once the page has loaded and ran them: painted() waits for both", async () => {
    const win = setup();
    await win.key("newTask");
    let done = false;
    const painted = win.painted().then((acks) => {
      done = true;
      return acks;
    });
    const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
    const says = (echo: number) => ({
      type: "rendered",
      last: 0,
      at: Date.now(),
      rev: newestRev(0),
      echo,
      mode: "newTask",
    });
    await turn();
    expect(done, "before the page is ready").toBe(false);
    await ui.panels[0]!.send({ type: "ready" });
    await win.refresh();
    await turn();
    expect(done, "before the page has painted").toBe(false);
    await ui.panels[0]!.send(says(0));
    await turn();
    expect(done, "before the page ran the key").toBe(false);
    await ui.panels[0]!.send(says(1));
    await expect(within(painted, 1000, "painted()")).resolves.toBeGreaterThan(0);
  });
});

describe("the agents' commands of the start page", () => {
  it("are asked again when the window shows again, not when only the focus moved", () => {
    const win = setup();
    let asked = 0;
    win.attachActions({
      toolsShown: () => void asked++,
      startTools: async () => [],
      firstRun: async () => undefined,
    } as never);
    win.open();
    const view = (visible: boolean) => ui.panels[0]!.view({ webviewPanel: { visible } });
    view(true);
    view(true);
    expect(asked).toBe(0);
    view(false);
    expect(asked).toBe(0);
    view(true);
    expect(asked).toBe(1);
  });
});
