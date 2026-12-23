// The session window and the LEMON tabs with this computer's LEMON host not answering
// (docs/extension.md sections 6.6, 6.10, 13 and 14.7, G8-HOSTDOWN-1): what a page read stays and
// nothing is read from the new connection until it answers; the state carries the reach the notice
// shows, and a tab with nothing read posts the notice alone; Start LEMON host is the status bar
// item's one start, and Show log opens the output channel.
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import { ChangesPanels } from "../changes/changesPanel";
import { ImpactPanels } from "../changes/impactPanel";
import { RevertPanels } from "../revert";
import { RunPanels } from "../runs";
import type { SessionWindowState, ToWebview } from "../shared/messages";
import { SessionWindow } from "./index";

const ui = vi.hoisted(() => ({
  panels: [] as { posted: unknown[]; send: (message: unknown) => Promise<void> }[],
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
          onDidChangeViewState: () => ({ dispose() {} }),
          onDidDispose: disposed.event,
          dispose: () => disposed.fire(),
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
const SESSION = {
  id: 7,
  seq: 3,
  workspace: "ws-1",
  actor: "claude-code",
  tool: "claude-code",
  title: "Shorter README",
  state: "ended",
  started: 1_000,
  ended: 2_000,
};

const PREVIEW = {
  id: "rp-1",
  digest: "sha256-1",
  target: { kind: "episode", episode: 14 },
  title: { code: "revert.title.episode", args: { number: 14, title: "Limits" }, text: "Limits" },
  ok: true,
  refusal: null,
  pause: null,
  files: [],
  also: [],
  ways: [],
};

/** A connection to this computer's host: what it was asked, and whether it answers. */
function connection(answers: boolean) {
  const calls: string[] = [];
  return {
    calls,
    call: async (method: string) => {
      calls.push(method);
      if (!answers) throw new Error("connect ECONNREFUSED");
      if (method === "journal.sessions") return { sessions: [SESSION] };
      if (method === "revert.preview") return PREVIEW;
      throw new Error(`not in this test: ${method}`);
    },
    onState: () => undefined,
  };
}

function setup() {
  const changed = new vscode.EventEmitter<void>();
  const shown: number[] = [];
  const service = {
    status: "connected" as string,
    reason: "",
    client: connection(true),
    get flow() {
      return this.client;
    },
    watchClient: null,
    starts: 0,
    onDidChange: changed.event,
    async start() {
      this.starts += 1;
      this.client = connection(false);
      this.status = "connecting";
      changed.fire();
    },
    stateList: () => [workspaceState],
    stateByWorkspace: (id: string) => (id === "ws-1" ? workspaceState : undefined),
    pollNow: () => undefined,
    latency: { rendered: () => undefined },
  };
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
    log: { line: () => undefined, show: () => shown.push(1) },
    l10n: new L10n({
      displayLanguage: () => "en",
      setting: () => "en",
      bundle: () => ({}),
      catalog: () => ({}),
      loaded: () => undefined,
    }),
    service,
  } as unknown as Lemon;
  const win = new SessionWindow(lemon);
  const go = (status: string, client = service.client) => {
    service.status = status;
    service.client = client;
    changed.fire();
  };
  return { win, lemon, service, shown, go };
}

/** What a tab posted last that shows something: its state or its `unavailable`. */
function lastShown(index: number): ToWebview | undefined {
  const posted = ui.panels[index]!.posted as ToWebview[];
  return posted.filter((m) => m.type === "state" || m.type === "unavailable").at(-1);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function lastState(): SessionWindowState {
  const posted = ui.panels.at(-1)!.posted as ToWebview[];
  const last = posted.filter((message) => message.type === "state").at(-1);
  if (last?.type !== "state") throw new Error("no state posted");
  return last.state as SessionWindowState;
}

beforeEach(() => {
  ui.panels = [];
});

describe("the session window while the host is not running", () => {
  it("keeps the sessions it read, reads nothing, and names the reach", async () => {
    const { win, service, go } = setup();
    win.open();
    await ui.panels[0]!.send({ type: "ready" });
    // The panel does not wait for the window's answer: the refresh after `ready` is waited here.
    await win.refresh();
    expect(lastState().sessions.map((row) => row.session.id)).toEqual([7]);
    expect(lastState().reach).toBeUndefined();

    // The host stops answering; a start makes a new connection that does not answer either.
    go("unreachable");
    await service.start();
    go("unreachable");
    await win.refresh();
    const down = lastState();
    expect(down.reach).toMatchObject({ state: "unreachable" });
    expect(down.sessions.map((row) => row.session.id)).toEqual([7]);
    expect(service.client.calls).toEqual([]);

    // It answers again: the notice goes and the new connection is read.
    const back = connection(true);
    go("connected", back);
    await win.refresh();
    expect(lastState().reach).toBeUndefined();
    expect(back.calls).toContain("journal.sessions");
    expect(lastState().sessions.map((row) => row.session.id)).toEqual([7]);
  });

  it("Start LEMON host is one start, however often it is pressed; Show log opens the channel", async () => {
    const { win, service, shown, go } = setup();
    win.open();
    await ui.panels[0]!.send({ type: "ready" });
    go("unreachable");
    await ui.panels[0]!.send({ type: "startHost" });
    await ui.panels[0]!.send({ type: "startHost" });
    // The status bar item `LEMON: host not running` opens the window with a restart: the same start.
    win.open({ restart: true });
    expect(service.starts).toBe(1);
    await win.refresh();
    expect(lastState().reach).toMatchObject({ state: "starting" });
    await ui.panels[0]!.send({ type: "showLog" });
    expect(shown).toEqual([1]);
  });
});

describe("the LEMON tabs while the host is not running", () => {
  it("a tab restored with nothing read shows the notice alone and asks the host nothing", async () => {
    const { lemon, service, go } = setup();
    go("unreachable", connection(false));
    await new ChangesPanels(lemon).open({ workspace: "ws-1", scope: { episode: 14 } });
    await new ImpactPanels(lemon).open({ workspace: "ws-1", paths: ["src/a.ts"] });
    await new RunPanels(lemon).open("run-7");
    await new RevertPanels(lemon).open({ workspace: "ws-1", target: PREVIEW.target as never });
    expect(ui.panels).toHaveLength(4);
    for (const [index, panel] of ui.panels.entries()) {
      await panel.send({ type: "ready" });
      await settle();
      expect(lastShown(index)).toMatchObject({
        type: "unavailable",
        reason: { code: "common.host.notRunning" },
        reach: { state: "unreachable" },
      });
    }
    expect(service.client.calls).toEqual([]);
  });

  it("the Revert tab keeps its preview while the host is down and checks it again once it answers", async () => {
    const { lemon, service, go } = setup();
    await new RevertPanels(lemon).open({ workspace: "ws-1", target: PREVIEW.target as never });
    await ui.panels[0]!.send({ type: "ready" });
    await settle();
    expect(lastShown(0)).toMatchObject({ type: "state", state: { preview: { id: "rp-1" } } });
    expect(service.client.calls).toEqual(["revert.preview"]);

    go("unreachable", connection(false));
    await settle();
    const down = lastShown(0);
    expect(down).toMatchObject({ type: "state", state: { preview: { id: "rp-1" } } });
    expect(down?.type === "state" && (down.state as { reach?: unknown }).reach).toMatchObject({
      state: "unreachable",
    });
    expect(service.client.calls).toEqual([]);

    const back = connection(true);
    go("connected", back);
    await settle();
    expect(back.calls).toEqual(["revert.preview"]);
    const fresh = lastShown(0);
    expect(fresh?.type === "state" && "reach" in fresh.state).toBe(false);
  });

  it("Start LEMON host and Show log work from a tab as from the session window", async () => {
    const { lemon, service, shown, go } = setup();
    go("unreachable", connection(false));
    await new ChangesPanels(lemon).open({ workspace: "ws-1", scope: { episode: 14 } });
    await ui.panels[0]!.send({ type: "ready" });
    await ui.panels[0]!.send({ type: "startHost" });
    await ui.panels[0]!.send({ type: "startHost" });
    await ui.panels[0]!.send({ type: "showLog" });
    expect(service.starts).toBe(1);
    expect(shown).toEqual([1]);
    await settle();
    expect(lastShown(0)).toMatchObject({ type: "unavailable", reach: { state: "starting" } });
  });
});
