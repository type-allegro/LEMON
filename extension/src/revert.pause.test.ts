// The Revert tab's pause notice (docs/extension.md section 13.5, N4-P2-37): `still working here`
// and the pause before the apply are said only for a session that runs by the one running rule
// (shared/running.ts), not for one that is idle, paused, done, failed or ended, whatever the host's
// journal state still says.
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HostError } from "./client";
import type { Lemon } from "./extension";
import { L10n } from "./l10n";
import { RevertPanels } from "./revert";
import type { Session } from "./shared/journal";
import type { RevertState, ToWebview } from "./shared/messages";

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
      showInformationMessage: async () => undefined,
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

const TARGET = { kind: "episode", episode: 14 } as const;
const PREVIEW = {
  id: "rp-1",
  digest: "sha256-1",
  target: TARGET,
  title: { code: "revert.title.episode", args: { number: 14, title: "Limits" }, text: "Limits" },
  ok: true,
  refusal: null,
  pause: { session: 5 },
  files: [],
  also: [],
  ways: [],
};

const sessionOf = (record: Partial<Session>) =>
  ({
    id: 5,
    actor: "claude-code",
    tool: "claude-code",
    title: "Add monthly budget limits",
    state: "running",
    process: null,
    now: null,
    ...record,
  }) as Session;

/** This computer's host, with session 5 of the workspace in `record`'s state. */
function setup(record: Partial<Session>) {
  const changed = new vscode.EventEmitter<void>();
  const session = sessionOf(record);
  const service = {
    status: "connected",
    reason: "",
    client: {
      call: async (method: string) => {
        if (method !== "revert.preview") throw new Error(`not in this test: ${method}`);
        return PREVIEW;
      },
      onState: () => undefined,
    },
    watchClient: null,
    onDidChange: changed.event,
    stateList: () => [],
    stateByWorkspace: () => ({ sessions: new Map([[5, session]]) }),
    pollNow: () => undefined,
    latency: { rendered: () => undefined },
  };
  const lemon = {
    context: { extensionUri: vscode.Uri.file("/ext") },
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
  return lemon;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The state the tab shows once its page is ready. */
async function shownState(record: Partial<Session>): Promise<RevertState> {
  await new RevertPanels(setup(record)).open({ workspace: "ws-1", target: TARGET });
  await settle();
  await ui.panels[0]!.send({ type: "ready" });
  await settle();
  const states = (ui.panels[0]!.posted as ToWebview[]).filter((m) => m.type === "state");
  const last = states.at(-1);
  if (!last || last.type !== "state") throw new Error("no state posted");
  return last.state as RevertState;
}

beforeEach(() => {
  ui.panels = [];
});

describe("the pause notice of the Revert tab", () => {
  it("names a running session that LEMON pauses before it writes", async () => {
    const state = await shownState({ state: "running" });
    expect(state.preview?.pause).toEqual({ session: 5 });
    expect(state.pauseSessions).toEqual([
      { session: 5, actor: "claude-code", title: "Add monthly budget limits" },
    ]);
  });

  it("has the number of its newest episode where the host says it", async () => {
    for (const [number, shown] of [
      [12, { number: 12 }],
      [null, {}],
    ] as const) {
      ui.panels = [];
      const state = await shownState({ state: "running", title: "", number } as Partial<Session>);
      expect(state.pauseSessions).toEqual([
        { session: 5, actor: "claude-code", title: "", ...shown },
      ]);
    }
  });

  it("says nothing of a pause for a session that is idle, paused, done or ended", async () => {
    for (const record of [
      { state: "idle" },
      { state: "paused" },
      { state: "ended" },
      { state: "running", process: { state: "idle" } },
      { state: "running", process: { state: "failed" } },
    ] as Partial<Session>[]) {
      ui.panels = [];
      const state = await shownState(record);
      expect(state.preview?.pause, JSON.stringify(record)).toBeNull();
      expect(state.pauseSessions, JSON.stringify(record)).toBeUndefined();
    }
  });

  it("names a session that waits for the person: its turn is still on", async () => {
    const state = await shownState({
      state: "idle",
      now: { activity: "approval" } as Session["now"],
    });
    expect(state.preview?.pause).toEqual({ session: 5 });
    expect(state.pauseSessions?.map((s) => s.title)).toEqual(["Add monthly budget limits"]);
  });
});

describe("several sessions at work on the files (RV23)", () => {
  type Answer = (params: Record<string, unknown>) => unknown;
  /** Sessions 5, 6 and 7 of this computer's host, which the preview says it pauses. */
  function several(answers: Record<string, Answer> = {}) {
    const lemon = setup({});
    const sessions = new Map(
      [5, 6, 7].map((id) => [id, sessionOf({ id, title: `Task ${id}` })] as const),
    );
    const calls: [string, Record<string, unknown>][] = [];
    const call = (from: string) => async (method: string, params: Record<string, unknown>) => {
      calls.push([`${from}${method}`, params]);
      const answer = answers[method];
      if (answer) return answer(params);
      if (method === "revert.preview")
        return { ...PREVIEW, pause: { session: 5, sessions: [5, 6, 7] } };
      if (method === "session.show")
        return { session: sessions.get(params.session as number), episodes: [] };
      throw new Error(`not in this test: ${method}`);
    };
    const service = lemon.service as unknown as Record<string, unknown>;
    service.client = { call: call(""), onState: () => undefined };
    // What waits for an agent has a connection of its own.
    service.sessionCalls = { call: call("agent:") };
    const folder = { path: "/w", name: "w" };
    service.stateByWorkspace = () => ({ sessions, folder, workspace: { root: "/w" } });
    const set = (id: number, state: Session["state"]) =>
      sessions.set(id, { ...sessions.get(id)!, state });
    return { lemon, calls, set };
  }
  const last = () => {
    const states = (ui.panels[0]!.posted as ToWebview[]).filter((m) => m.type === "state");
    return (states.at(-1) as unknown as { state: RevertState }).state;
  };
  async function open(lemon: Lemon) {
    await new RevertPanels(lemon).open({ workspace: "ws-1", target: TARGET });
    await settle();
    await ui.panels[0]!.send({ type: "ready" });
    await settle();
  }
  const press = async () => {
    await ui.panels[0]!.send({
      type: "revertApply",
      preview: "rp-1",
      digest: "sha256-1",
      retire: [],
    });
    await settle();
  };

  it("names those that run now, and none that is paused already", async () => {
    const { lemon, set } = several();
    set(5, "paused");
    await open(lemon);
    expect(last().preview.pause).toEqual({ session: 6, sessions: [6, 7] });
    expect(last().pauseSessions).toEqual([
      { session: 6, actor: "claude-code", title: "Task 6" },
      { session: 7, actor: "claude-code", title: "Task 7" },
    ]);
  });

  it("offers Continue of each the refused apply paused, over the connection for agents", async () => {
    const { lemon, calls, set } = several({
      "revert.apply": () => {
        // The third did not reach its pause point.
        set(5, "paused");
        set(6, "paused");
        throw new HostError("stale", "Claude Code · “Task 7” did not reach …", true, "x");
      },
      "session.continue": ({ session }) => set(session as number, "running"),
    });
    await open(lemon);
    await press();
    expect(last().paused?.map((s) => s.title)).toEqual(["Task 5", "Task 6"]);
    expect(last().preview.pause?.sessions).toEqual([7]);
    await ui.panels[0]!.send({ type: "continue", host: "local", session: 6 });
    await settle();
    const [method, params] = calls.find(([m]) => m.endsWith("session.continue"))!;
    expect(method).toBe("agent:session.continue");
    expect(params).toMatchObject({ session: 6, change: expect.any(String) });
    expect(last().paused?.map((s) => s.title)).toEqual(["Task 5"]);
    // It works here again: the next press pauses it once more, and the notice says so.
    expect(last().preview.pause?.sessions).toEqual([6, 7]);
    // Only a session the tab named is continued.
    await ui.panels[0]!.send({ type: "continue", host: "local", session: 7 });
    expect(calls.filter(([m]) => m.endsWith("session.continue"))).toHaveLength(1);
  });

  it("still offers it after the revert went through", async () => {
    const { lemon, set } = several({
      "revert.apply": () => {
        for (const id of [5, 6, 7]) set(id, "paused");
        return { revert: "rv-1", files: ["a.txt"], session: 2, episode: 20 };
      },
      "session.continue": ({ session }) => set(session as number, "running"),
    });
    await open(lemon);
    await press();
    expect(last().stage).toBe("applied");
    expect(last().paused).toHaveLength(3);
    for (const session of [5, 6, 7])
      await ui.panels[0]!.send({ type: "continue", host: "local", session });
    await settle();
    expect(last().stage).toBe("applied");
    expect(last().paused).toBeUndefined();
  });
});

describe("the writer of the changes in the Revert tab", () => {
  it("is the label of the tool that sent them (section 3.1)", async () => {
    const bot = { actor: "other", tool: "budget-bot", state: "ended", episodes: [14] };
    expect((await shownState(bot as Partial<Session>)).ownTool).toBe("budget-bot");
    ui.panels = [];
    expect((await shownState({ state: "ended", episodes: [14] })).ownTool).toBeUndefined();
  });
});
