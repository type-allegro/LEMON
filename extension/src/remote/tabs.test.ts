// Desktop's tabs (docs/extension.md section 15.4): RM14 the host routing of a tab's calls, RM15 a
// desktop Run read, approved and rejected over the remote connection with the confirmations that
// name desktop, RM16 desktop's Changes, Impact and Revert tabs fed by desktop and their writes off
// while the link is down, RM17 the session window's desktop branches (tabs, Always allow with its
// rule, saveRule, removeRule, the start screen and the stop of a Run session).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import type { CodeRun } from "../shared/coderun";
import type { Language, Messages } from "../shared/l10n";
import { ChangesPanels } from "../changes/changesPanel";
import { ImpactPanels } from "../changes/impactPanel";
import { RevertPanels } from "../revert";
import { approveKey, approveRun, loadRunState, rejectRun } from "../runs";
import { SessionWindow } from "../window";
import { RemoteError } from "./link";
import * as route from "./route";

const ui = vi.hoisted(() => ({
  warning: [] as { text: string; detail?: string; items: string[] }[],
  info: [] as string[],
  error: [] as string[],
  /** What the next modal answers: the button text, or undefined for Cancel. */
  pick: undefined as string | ((items: string[]) => string | undefined) | undefined,
  input: "" as string | undefined,
  commands: [] as [string, unknown][],
  panels: [] as {
    title: string;
    posted: unknown[];
    send: (message: unknown) => Promise<void>;
  }[],
  terminals: 0,
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const answer = (items: string[]) => (typeof ui.pick === "function" ? ui.pick(items) : ui.pick);
  return {
    ...actual,
    window: {
      ...actual.window,
      showWarningMessage: async (text: string, ...rest: unknown[]) => {
        const options =
          typeof rest[0] === "object" && rest[0] !== null ? (rest[0] as { detail?: string }) : {};
        const items = rest.filter((item): item is string => typeof item === "string");
        ui.warning.push({ text, detail: options.detail, items });
        return items.length ? answer(items) : undefined;
      },
      showInformationMessage: async (text: string) => {
        ui.info.push(text);
        return undefined;
      },
      showErrorMessage: async (text: string) => {
        ui.error.push(text);
        return undefined;
      },
      showInputBox: async () => ui.input,
      createWebviewPanel: (_type: string, title: string) => fakePanel(title),
      createTerminal: () => {
        ui.terminals += 1;
        return { show() {}, sendText() {} };
      },
      terminals: [],
      activeTextEditor: undefined,
      tabGroups: { all: [] },
    },
    commands: {
      executeCommand: async (command: string, arg?: unknown) => {
        ui.commands.push([command, arg]);
      },
      registerCommand: () => ({ dispose() {} }),
    },
    workspace: {
      onDidChangeConfiguration: () => ({ dispose() {} }),
      getConfiguration: () => ({ get: () => undefined }),
      textDocuments: [],
    },
    ViewColumn: { Active: -1, One: 1, Two: 2 },
  };

  function fakePanel(title: string) {
    const listeners: ((message: unknown) => unknown)[] = [];
    const disposed = new actual.EventEmitter<void>();
    const entry = {
      title,
      posted: [] as unknown[],
      send: async (message: unknown) => {
        for (const listener of listeners) await listener(message);
      },
    };
    ui.panels.push(entry);
    return {
      get title() {
        return entry.title;
      },
      set title(value: string) {
        entry.title = value;
      },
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
  }
});

/** desktop as the extension sees it: its link, its fingerprint and the calls sent over it. */
const desktop = vi.hoisted(() => ({
  state: "connected",
  calls: [] as [string, Record<string, unknown>][],
  answers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
  listeners: new Set<() => void>(),
  paired: true,
}));

vi.mock("./index", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./index")>();
  const { RemoteError: Away } = await vi.importActual<typeof import("./link")>("./link");
  const remote = {
    id: "desktop",
    fingerprint: "3F2A-9C11-77D0-1B4E",
    get link() {
      return { state: desktop.state };
    },
    client: () => ({
      call: async (method: string, params: Record<string, unknown>) => {
        if (desktop.state !== "connected") throw new Away("away", "desktop is away");
        desktop.calls.push([method, params]);
        const answer = desktop.answers[method];
        if (!answer) throw new Error(`no answer for ${method}`);
        return answer(params);
      },
    }),
    workspaces: () => [
      { host: "desktop", workspace: { id: "dw1" } },
      { host: "desktop", workspace: { id: "dw2" } },
    ],
    workspace: (id: string) => ({ id }),
    local: <T extends { host: string }>(record: T) => ({ ...record, host: "desktop" }),
    uncertain: () => null,
    kick() {},
    rows: () => [],
    view: () => null,
  };
  return {
    ...actual,
    activeRemote: () => (desktop.paired ? remote : null),
    onDidChangeRemote: (listener: () => void) => {
      desktop.listeners.add(listener);
      return { dispose: () => desktop.listeners.delete(listener) };
    },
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

/** This computer's host, which no desktop tab may reach. */
const local = { calls: [] as string[] };

function fakeLemon(): Lemon {
  const l10n = new L10n({
    displayLanguage: () => "en",
    setting: () => "en",
    bundle: (language) => bundles[language],
    catalog: () => ({}),
    loaded: () => undefined,
  });
  return {
    context: {
      extensionUri: vscode.Uri.file("/ext"),
      globalState: memento(),
      workspaceState: memento(),
    },
    log: { line: () => undefined },
    l10n,
    service: {
      status: "connected",
      client: {
        call: async (method: string) => {
          local.calls.push(method);
          throw new Error(`this computer's host was asked ${method}`);
        },
      },
      stateList: () => [],
      stateByWorkspace: () => undefined,
      onDidChange: () => ({ dispose() {} }),
      pollNow: () => undefined,
      latency: { rendered: () => undefined },
    },
  } as unknown as Lemon;
}

function run(over: Partial<CodeRun> = {}): CodeRun {
  return {
    id: "run-7",
    number: 7,
    title: "Fix the retry",
    workspace: "dw1",
    state: "verified",
    base: { branch: "main", head: "0123456789abcdef" },
    agents: [{ letter: "A", tool: "claude-code", session: 41, worktree: "/work/wt-a" }],
    applied: null,
    merge: { error: null },
    ...over,
  } as unknown as CodeRun;
}

beforeEach(() => {
  ui.warning = [];
  ui.info = [];
  ui.error = [];
  ui.pick = undefined;
  ui.input = "";
  ui.commands = [];
  ui.panels = [];
  ui.terminals = 0;
  desktop.state = "connected";
  desktop.calls = [];
  desktop.answers = {};
  desktop.paired = true;
  desktop.listeners.clear();
  local.calls = [];
});

const methods = () => desktop.calls.map(([method]) => method);
const changeRemote = () => {
  for (const listener of desktop.listeners) listener();
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("RM14 a tab's calls go to the tab's host", () => {
  it("sends desktop's calls over the link and this computer's to its host", async () => {
    const lemon = fakeLemon();
    desktop.answers["changes.list"] = () => ({ files: [] });
    expect(await route.hostCall(lemon, "desktop", "changes.list", { workspace: "dw1" })).toEqual({
      files: [],
    });
    expect(desktop.calls).toEqual([["changes.list", { workspace: "dw1" }]]);
    await expect(route.hostCall(lemon, "local", "changes.list", {})).rejects.toThrow(
      "this computer's host was asked changes.list",
    );
    expect(local.calls).toEqual(["changes.list"]);
  });

  it("names desktop in a tab title, and refuses a desktop write while the link is down", async () => {
    const lemon = fakeLemon();
    expect(route.hostTitle(lemon, "desktop", "Changes")).toBe("Changes · desktop");
    expect(route.hostTitle(lemon, "local", "Changes")).toBe("Changes");
    expect(route.linkDown("desktop")).toBe(false);
    expect(route.refusedWhileDown(lemon, "desktop")).toBe(false);
    desktop.state = "lost";
    expect(route.linkDown("desktop")).toBe(true);
    expect(route.linkDown("local")).toBe(false);
    expect(route.refusedWhileDown(lemon, "desktop")).toBe(true);
    expect(route.refusedWhileDown(lemon, "local")).toBe(false);
    expect(ui.warning.map((w) => w.text)).toEqual([
      "desktop does not answer. Approve, Reject, Revert and Apply are off until it is back; nothing was sent.",
    ]);
    desktop.paired = false;
    expect(route.hostKnown(lemon, "desktop")).toBe(false);
    await expect(route.hostCall(lemon, "desktop", "changes.list", {})).rejects.toThrow(
      "No desktop is paired. Pair with desktop first.",
    );
  });
});

describe("RM15 a desktop Run is read and approved on desktop", () => {
  it("reads the Run, its events and its agents' sessions from desktop", async () => {
    desktop.answers["coderun.show"] = () => run();
    desktop.answers["coderun.events"] = () => ({ events: [], more: false });
    desktop.answers["journal.session"] = () => ({
      session: { id: 41, host: "local", workspace: "dw1" },
      steps: [],
    });
    const state = await loadRunState(fakeLemon(), "desktop", "run-7");
    expect(state.host).toBe("desktop");
    expect(state.run.number).toBe(7);
    expect(methods()).toEqual(["coderun.show", "coderun.events", "journal.session"]);
    expect(local.calls).toEqual([]);
    expect(state).not.toHaveProperty("incomplete");
  });

  it("says that the history lacks an event which three answers did not have", async () => {
    const event = (seq: number, state: string) => ({
      seq,
      at: seq,
      kind: "run.state",
      body: { state },
    });
    desktop.answers["coderun.show"] = () => ({ ...run(), agents: [] });
    desktop.answers["coderun.events"] = () => ({
      events: [event(1, "running"), event(3, "verifying")],
      more: false,
    });
    const state = await loadRunState(fakeLemon(), "desktop", "run-7");
    expect(state.incomplete).toBe(true);
    expect(methods().filter((method) => method === "coderun.events")).toHaveLength(3);
  });

  it("applies the files after a modal that names desktop and its fingerprint, with the kept command", async () => {
    const lemon = fakeLemon();
    desktop.answers["coderun.show"] = () => run();
    desktop.answers["coderun.preview"] = () => ({
      files: [{ path: "src/a.ts" }, { path: "src/b.ts" }],
      digest: "d-1",
    });
    desktop.answers["coderun.approve"] = () => ({
      run: run({ state: "approved" } as Partial<CodeRun>),
      files: ["src/a.ts", "src/b.ts"],
    });
    ui.pick = (items) => items[0];
    const result = await approveRun(lemon, "desktop", "run-7");
    expect(result?.files).toEqual(["src/a.ts", "src/b.ts"]);
    expect(ui.warning[0]).toMatchObject({
      text: "Apply Run #7 on desktop (3F2A-9C11-77D0-1B4E) to main? 2 files are written there, once.",
      detail: "src/a.ts\nsrc/b.ts",
      items: ["Apply to main"],
    });
    const approve = desktop.calls.find(([method]) => method === "coderun.approve")![1];
    const kept = lemon.context.workspaceState.get<{ command: string }>(approveKey("run-7"));
    expect(approve).toMatchObject({ run: "run-7", digest: "d-1", command: kept?.command });
    expect(ui.info).toEqual(["Run #7 on desktop is in main: 2 files applied once."]);
    expect(local.calls).toEqual([]);
  });

  it("sends nothing when the person cancels, and nothing while the link is down", async () => {
    const lemon = fakeLemon();
    desktop.answers["coderun.show"] = () => run();
    desktop.answers["coderun.preview"] = () => ({ files: [{ path: "src/a.ts" }], digest: "d-1" });
    ui.pick = undefined;
    expect(await approveRun(lemon, "desktop", "run-7")).toBeNull();
    expect(methods()).toEqual(["coderun.show", "coderun.preview"]);
    desktop.calls = [];
    desktop.state = "lost";
    expect(await approveRun(lemon, "desktop", "run-7")).toBeNull();
    await rejectRun(lemon, "desktop", "run-7");
    expect(desktop.calls).toEqual([]);
    expect(ui.warning.slice(1).map((w) => w.text)).toEqual([
      "desktop does not answer. Approve, Reject, Revert and Apply are off until it is back; nothing was sent.",
      "desktop does not answer. Approve, Reject, Revert and Apply are off until it is back; nothing was sent.",
    ]);
  });

  it("says a write that was on its way as the link dropped is checked when desktop is back", async () => {
    const lemon = fakeLemon();
    desktop.answers["coderun.show"] = () => run();
    desktop.answers["coderun.preview"] = () => ({ files: [{ path: "src/a.ts" }], digest: "d-1" });
    desktop.answers["coderun.approve"] = () => {
      throw new RemoteError("away", "desktop dropped", {
        uncertain: { method: "coderun.approve" },
      });
    };
    expect(await approveRun(lemon, "desktop", "run-7", undefined, "d-1")).toBeNull();
    expect(ui.warning).toEqual([]);
    expect(ui.error).toEqual([]);
    expect(ui.info).toEqual([
      "This was sent as the connection to desktop dropped. LEMON sends it once more when desktop is back and shows Applied or the reason.",
    ]);
  });

  it("rejects after a modal that names desktop, over the link", async () => {
    desktop.answers["coderun.reject"] = () => run({ state: "rejected" } as Partial<CodeRun>);
    ui.pick = (items) => items[0];
    ui.input = "Not this one";
    await rejectRun(fakeLemon(), "desktop", "run-7");
    expect(ui.warning[0]!.text).toBe(
      "Reject this Run on desktop (3F2A-9C11-77D0-1B4E)? Nothing is applied and its worktrees there are removed.",
    );
    expect(desktop.calls).toEqual([
      ["coderun.reject", expect.objectContaining({ run: "run-7", reason: "Not this one" })],
    ]);
  });
});

describe("RM16 desktop's Changes, Impact and Revert tabs", () => {
  const list = () => ({
    files: [],
    groups: [],
    totals: { files: 0, added: 0, removed: 0 },
  });
  const states = (panel: { posted: unknown[] }) =>
    panel.posted.filter(
      (m): m is { type: "state"; state: Record<string, unknown> } =>
        (m as { type?: string }).type === "state",
    );

  it("loads the Changes tab from desktop and keeps it, writes off, while the link is down", async () => {
    desktop.answers["changes.list"] = list;
    const panels = new ChangesPanels(fakeLemon());
    await panels.open({ host: "desktop", workspace: "dw1", scope: { session: 4 } });
    const panel = ui.panels[0]!;
    expect(panel.title).toBe("Changes · Session · desktop");
    await panel.send({ type: "ready" });
    await settle();
    expect(methods()).toEqual(["changes.list"]);
    expect(states(panel).at(-1)!.state).toMatchObject({ host: "desktop", workspace: "dw1" });
    expect(states(panel).at(-1)!.state.linkDown).toBeUndefined();
    desktop.calls = [];
    desktop.state = "lost";
    changeRemote();
    await settle();
    expect(desktop.calls).toEqual([]);
    expect(states(panel).at(-1)!.state).toMatchObject({ host: "desktop", linkDown: true });
    expect(local.calls).toEqual([]);
  });

  it("reads again at once when the link changes, else at most once a second and once more at the end", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      desktop.answers["changes.list"] = list;
      const panels = new ChangesPanels(fakeLemon());
      await panels.open({ host: "desktop", workspace: "dw1", scope: { session: 4 } });
      const reads: number[] = [];
      desktop.answers["changes.list"] = () => {
        reads.push(Date.now() - 1_000_000);
        // Desktop has news with every answer, the worst a busy session can do.
        changeRemote();
        return list();
      };
      changeRemote();
      await vi.advanceTimersByTimeAsync(3500);
      expect(reads).toEqual([0, 1000, 2000, 3000]);
      desktop.answers["changes.list"] = list;
      await vi.advanceTimersByTimeAsync(2000);
      desktop.calls = [];
      await vi.advanceTimersByTimeAsync(10_000);
      expect(desktop.calls).toEqual([]);
      // The news of the last moment is read, and a link that drops shows at once.
      changeRemote();
      changeRemote();
      await vi.advanceTimersByTimeAsync(0);
      expect(methods()).toEqual(["changes.list"]);
      await vi.advanceTimersByTimeAsync(1000);
      expect(methods()).toEqual(["changes.list", "changes.list"]);
      changeRemote();
      desktop.state = "lost";
      changeRemote();
      const panel = ui.panels[0]!;
      await panel.send({ type: "ready" });
      await vi.advanceTimersByTimeAsync(0);
      expect(states(panel).at(-1)!.state).toMatchObject({ linkDown: true });
      panels.dispose();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("loads the Impact tab from desktop and runs no desktop test in a terminal here", async () => {
    desktop.answers["flow.impact"] = (params) => ({
      start: { path: "src/a.ts", symbol: null },
      run: ["npm test"],
      params,
    });
    desktop.answers["changes.list"] = list;
    const panels = new ImpactPanels(fakeLemon());
    await panels.open({ host: "desktop", workspace: "dw1", paths: ["src/a.ts"] });
    const panel = ui.panels[0]!;
    expect(panel.title).toBe("Impact · desktop");
    await panel.send({ type: "ready" });
    await settle();
    const impact = desktop.calls.find(([method]) => method === "flow.impact")![1];
    expect(impact).toEqual({ workspace: "dw1", paths: ["src/a.ts"] });
    expect(states(panel).at(-1)!.state).toMatchObject({ host: "desktop" });
    await panel.send({ type: "runTests", commands: ["npm test"] });
    expect(ui.terminals).toBe(0);
    expect(ui.info).toEqual(["These tests belong to desktop's checkout. Run them on desktop."]);
    expect(panels.activeTests()).toBeNull();
    expect(local.calls).toEqual([]);
  });

  it("previews a revert on desktop and sends no apply while the link is down", async () => {
    const preview = {
      id: "p-1",
      digest: "g-1",
      target: { kind: "run", run: "run-7" },
      title: { code: "x", args: { number: 7 }, text: "Revert Run #7" },
      ok: true,
      refusal: null,
      pause: null,
      files: [],
      also: [],
      ways: [],
    };
    desktop.answers["revert.preview"] = () => preview;
    desktop.answers["revert.apply"] = () => ({ files: [], episode: 3 });
    const panels = new RevertPanels(fakeLemon());
    await panels.open({ host: "desktop", workspace: "dw1", target: { kind: "run", run: "run-7" } });
    const panel = ui.panels[0]!;
    await panel.send({ type: "ready" });
    await settle();
    expect(methods()).toEqual(["revert.preview"]);
    expect(desktop.calls[0]![1]).toEqual({
      workspace: "dw1",
      target: { kind: "run", run: "run-7" },
    });
    expect(panel.title).toBe("Revert Run #7 · desktop");
    desktop.state = "lost";
    await panels.activeEntry()!.apply("p-1", "g-1", []);
    expect(methods()).toEqual(["revert.preview"]);
    desktop.state = "connected";
    await panels.activeEntry()!.apply("p-1", "g-1", []);
    expect(desktop.calls.at(-1)).toEqual([
      "revert.apply",
      expect.objectContaining({ workspace: "dw1", preview: "p-1", digest: "g-1" }),
    ]);
    expect(local.calls).toEqual([]);
  });
});

describe("RM16 Cancel in desktop's Revert tab", () => {
  const edit = { kind: "edit", event: 7 } as const;
  const preview = (over: object = {}) => ({
    id: "p-1",
    digest: "g-1",
    target: edit,
    title: { code: "revert.title.edit", args: { number: 14, path: "src/a.txt" }, text: "x" },
    ok: true,
    refusal: null,
    pause: null,
    files: [{ path: "src/a.txt", tree: "" }],
    also: [],
    ways: [],
    ...over,
  });
  type Request = Parameters<RevertPanels["open"]>[0];

  /** What `lemon.openChanges` is asked for when Cancel is pressed, and that the tab closed. */
  async function cancel(req: Omit<Request, "host" | "workspace">, before = () => {}) {
    ui.panels = [];
    ui.commands = [];
    desktop.answers["revert.preview"] = ({ target }) => preview({ target });
    const panels = new RevertPanels(fakeLemon());
    await panels.open({ host: "desktop", workspace: "dw1", ...req });
    const panel = ui.panels[0]!;
    await panel.send({ type: "ready" });
    await settle();
    before();
    await panel.send({ type: "openTab", tab: "changes", host: "desktop", workspace: "dw1" });
    await settle();
    expect(panels.activeEntry(), "the tab closed").toBeUndefined();
    // Nothing of a desktop tab is asked of this computer or shown of it.
    expect(local.calls).toEqual([]);
    expect(ui.commands.map(([command]) => command)).toEqual(["lemon.openChanges"]);
    return ui.commands[0]![1];
  }
  const changes = (scope: object) => ({ host: "desktop", workspace: "dw1", scope });
  const listed = (edits: object[]) => () => ({
    files: [{ path: "src/a.txt", tree: "", edits }],
    groups: [],
    totals: {},
  });

  it("goes back to desktop's Changes on what the revert was opened from, or is a part of", async () => {
    const scope = { since: 5 };
    expect(await cancel({ target: edit, from: "changes", scope })).toEqual(changes(scope));
    expect(await cancel({ target: { kind: "episode", episode: 3 } })).toEqual(
      changes({ episode: 3 }),
    );
    expect(await cancel({ target: { kind: "run", run: "run-7" } })).toEqual(
      changes({ run: "run-7" }),
    );
    const file = { kind: "file", path: "src/a.txt", tree: "" } as const;
    expect(await cancel({ target: { ...file, session: 4 } })).toEqual(changes({ session: 4 }));
    expect(await cancel({ target: { ...file, scope } })).toEqual(changes(scope));
  });

  it("asks desktop whose edit it was when the revert came from the editor or a timeline", async () => {
    desktop.answers["changes.list"] = listed([
      { event: 6, episode: 40, session: 4 },
      { event: 7, episode: 41, session: 4 },
    ]);
    expect(await cancel({ target: edit })).toEqual(changes({ episode: 41 }));
    expect(desktop.calls.at(-1)).toEqual([
      "changes.list",
      { workspace: "dw1", scope: { paths: ["src/a.txt"] } },
    ]);
    desktop.answers["changes.list"] = listed([{ event: 7, episode: null, session: 4 }]);
    expect(await cancel({ target: edit })).toEqual(changes({ session: 4 }));
  });

  it("shows the changes of the file when desktop cannot say it, and never this computer's", async () => {
    const file = changes({ paths: ["src/a.txt"] });
    desktop.answers["changes.list"] = listed([]);
    expect(await cancel({ target: edit })).toEqual(file);
    // Its link dropped meanwhile.
    const drop = () => void (desktop.state = "lost");
    expect(await cancel({ target: edit }, drop)).toEqual(file);
  });

  it("says that desktop's LEMON is older where it does not know the scope of several sessions", async () => {
    const said = async (data: Record<string, unknown>) => {
      ui.panels = [];
      desktop.answers["revert.preview"] = () => {
        throw new RemoteError("invalid", "The revert target is not valid.", data, true);
      };
      const target = { kind: "file", path: "a.txt", tree: "", scope: { since: 5 } } as const;
      await new RevertPanels(fakeLemon()).open({ host: "desktop", workspace: "dw1", target });
      await settle();
      await ui.panels[0]!.send({ type: "ready" });
      await settle();
      const last = ui.panels[0]!.posted.at(-1) as { type: string; reason?: { text: string } };
      return last.reason?.text;
    };
    expect(await said({ kind: "invalid" })).toMatch(/^LEMON on desktop is older than this window/);
    const coded = { code: "changes.refused.unknownWorkspace", args: {}, text: "x" };
    expect(await said({ kind: "invalid", coded })).toMatch(/^LEMON could not prepare/);
  });

  it("continues a session of desktop over the link", async () => {
    let state = "running";
    const session = () => ({ id: 9, workspace: "dw1", actor: "codex", title: "Tests", state });
    desktop.answers["revert.preview"] = () => preview({ pause: { session: 9, sessions: [9] } });
    desktop.answers["session.show"] = () => ({ session: session(), episodes: [] });
    desktop.answers["revert.apply"] = () => {
      state = "paused";
      throw new RemoteError("stale", "Files changed since the preview: a.txt.", {}, true);
    };
    desktop.answers["session.continue"] = () => {
      state = "running";
      return session();
    };
    await new RevertPanels(fakeLemon()).open({ host: "desktop", workspace: "dw1", target: edit });
    const panel = ui.panels[0]!;
    await panel.send({ type: "ready" });
    await settle();
    const paused = () => {
      const posted = panel.posted as { type: string; state?: { paused?: unknown } }[];
      return posted.filter((m) => m.type === "state").at(-1)!.state!.paused;
    };
    await panel.send({ type: "revertApply", preview: "p-1", digest: "g-1", retire: [] });
    await settle();
    expect(paused()).toEqual([{ session: 9, actor: "codex", title: "Tests" }]);
    desktop.state = "lost";
    await panel.send({ type: "continue", host: "desktop", session: 9 });
    expect(methods()).not.toContain("session.continue");
    desktop.state = "connected";
    await panel.send({ type: "continue", host: "desktop", session: 9 });
    await settle();
    expect(methods()).toContain("session.continue");
    expect(paused()).toBeUndefined();
    expect(local.calls).toEqual([]);
  });
});

describe("RM17 the session window's desktop branches", () => {
  async function windowWith(session: Record<string, unknown> = {}) {
    const win = new SessionWindow(fakeLemon());
    const row = {
      host: "desktop",
      session: { id: 12, host: "desktop", workspace: "dw1", actor: "codex", ...session },
      pending: 1,
      group: "running",
    };
    const inner = win as unknown as {
      state: { sessions: unknown[] };
      detail: unknown;
      startChosen: boolean;
      remoteMessage(message: unknown): Promise<void>;
    };
    inner.state.sessions = [row];
    // The detail desktop sent for the selected session: it asks for `approval`.
    const pending = (approval: string) => {
      inner.detail = {
        session: row.session,
        events: [],
        approvals: [{ id: approval, state: "pending", session: 12 }],
        questions: [],
      };
    };
    pending("ap-1");
    return Object.assign(inner, { pending });
  }
  const rule = {
    match: { kind: "command", prefix: "npm test" },
    agent: "codex",
    session: null,
  };

  it("sends Always allow and Allow for this session with their rule", async () => {
    const win = await windowWith();
    desktop.answers["approval.decide"] = () => ({ state: "approved" });
    await win.remoteMessage({
      type: "approve",
      host: "desktop",
      approval: "ap-1",
      decision: "allowAlways",
      rule,
    });
    win.pending("ap-2");
    await win.remoteMessage({
      type: "approve",
      host: "desktop",
      approval: "ap-2",
      decision: "allowSession",
      rule: { ...rule, session: 12 },
    });
    expect(
      desktop.calls.map(([, params]) => [params.approval, params.decision, params.rule]),
    ).toEqual([
      ["ap-1", "allowAlways", rule],
      ["ap-2", "allowSession", { ...rule, session: 12 }],
    ]);
    expect(desktop.calls.every(([method, p]) => method === "approval.decide" && p.change)).toBe(
      true,
    );
  });

  it("saves and removes a rule that desktop's list names, and nothing else", async () => {
    const win = await windowWith();
    const stored = {
      id: "rule-1",
      workspace: "dw2",
      agent: "codex",
      toolName: "Bash",
      match: { kind: "command", prefix: "npm" },
      session: null,
      risk: [],
      created: 1,
      seq: 2,
    };
    desktop.answers["approval.rules"] = (params) => ({
      rules: params.workspace === "dw2" ? [stored] : [],
    });
    desktop.answers["approval.saveRule"] = () => stored;
    desktop.answers["approval.removeRule"] = () => ({ removed: true });
    await win.remoteMessage({
      type: "saveRule",
      host: "desktop",
      rule: { ...stored, match: { kind: "command", prefix: "npm run" } },
    });
    await win.remoteMessage({ type: "removeRule", host: "desktop", rule: "rule-1" });
    await win.remoteMessage({ type: "removeRule", host: "desktop", rule: "rule-9" });
    expect(methods()).toEqual([
      "approval.rules",
      "approval.saveRule",
      "approval.rules",
      "approval.rules",
      "approval.removeRule",
      "approval.rules",
      "approval.rules",
    ]);
    expect(desktop.calls[1]![1]).toMatchObject({
      rule: {
        id: "rule-1",
        workspace: "dw2",
        agent: "codex",
        toolName: "Bash",
        match: { kind: "command", prefix: "npm run" },
        session: null,
        risk: [],
      },
    });
    expect(desktop.calls[4]![1]).toMatchObject({ rule: "rule-1" });
  });

  it("opens desktop's Changes and Run tabs with the desktop host, and chooses the start screen", async () => {
    const win = await windowWith();
    const changes = {
      type: "openTab",
      tab: "changes",
      host: "desktop",
      workspace: "dw1",
      scope: { session: 12 },
    };
    const runTab = { type: "openTab", tab: "run", host: "desktop", workspace: "dw1", run: "run-7" };
    await win.remoteMessage(changes);
    await win.remoteMessage(runTab);
    expect(ui.commands).toEqual([
      ["lemon.openChanges", changes],
      ["lemon.openRun", runTab],
    ]);
    expect(win.startChosen).toBe(false);
    await win.remoteMessage({ type: "select", host: "desktop", session: null });
    expect(win.startChosen).toBe(true);
  });

  it("asks before it stops the session of a desktop Run", async () => {
    const win = await windowWith({ run: "run-7" });
    desktop.answers["session.stop"] = () => ({ id: 12 });
    ui.pick = undefined;
    await win.remoteMessage({ type: "stop", host: "desktop", session: 12 });
    expect(desktop.calls).toEqual([]);
    ui.pick = (items) => items[0];
    await win.remoteMessage({ type: "stop", host: "desktop", session: 12 });
    expect(methods()).toEqual(["session.stop"]);
  });
});
