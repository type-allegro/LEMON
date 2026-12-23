// The composer's Tools picker reaches the host (docs/extension.md sections 7.4 and 15.4): the
// `tools` message of a session the window lists calls `session.tools` with the session and the
// choice, on this computer and through desktop, and the window reads the state again; a refusal
// shows the host's sentence where every other command error of the window shows.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HostError } from "../client";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import type { Language, Messages } from "../shared/l10n";
import { SessionWindow } from "./index";
import { windowMessage } from "./messages";

const ui = vi.hoisted(() => ({ error: [] as string[], warning: [] as string[] }));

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
    },
    workspace: {
      onDidChangeConfiguration: () => ({ dispose() {} }),
      getConfiguration: () => ({ get: () => undefined }),
      textDocuments: [],
    },
  };
});

/** desktop as the window sees it: its link and the calls sent over it. */
const desktop = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  answer: (() => ({})) as (method: string, params: Record<string, unknown>) => unknown,
  kicks: 0,
}));

vi.mock("../remote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../remote")>();
  const remote = {
    id: "desktop",
    fingerprint: "3F2A-9C11-77D0-1B4E",
    link: { state: "connected" },
    client: () => ({
      call: async (method: string, params: Record<string, unknown>) => {
        desktop.calls.push([method, params]);
        return desktop.answer(method, params);
      },
    }),
    workspaces: () => [{ host: "desktop", workspace: { id: "dw1" } }],
    workspace: (id: string) => ({ id }),
    local: <T extends { host: string }>(record: T) => ({ ...record, host: "desktop" }),
    uncertain: () => null,
    kick() {
      desktop.kicks += 1;
    },
    rows: () => [],
    view: () => null,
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

/** This computer's host: the calls it got, and what it answers. */
const local = {
  calls: [] as [string, Record<string, unknown>][],
  answer: (() => ({})) as (method: string, params: Record<string, unknown>) => unknown,
  polls: 0,
};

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
      get flow() {
        return this.client;
      },
      client: {
        call: async (method: string, params: Record<string, unknown>) => {
          local.calls.push([method, params]);
          return local.answer(method, params);
        },
      },
      stateList: () => [],
      stateByWorkspace: () => undefined,
      onDidChange: () => ({ dispose() {} }),
      pollNow: () => {
        local.polls += 1;
      },
      latency: { rendered: () => undefined },
    },
  } as unknown as Lemon;
}

type Inner = {
  state: { sessions: unknown[] };
  panel: unknown;
  ready: boolean;
  client: unknown;
  summary: Map<string, { id: number; process?: unknown }[]>;
};

/** The writes a host got: the reads of the window's refresh after a command are left out. */
const writes = (calls: [string, Record<string, unknown>][]) =>
  calls.filter(([method]) => method.startsWith("session."));

/** An open, ready window that lists session 7 of `host`, a driven Claude Code session. */
function windowWith(host: string, control = "driven") {
  const lemon = fakeLemon();
  const win = new SessionWindow(lemon);
  const inner = win as unknown as Inner;
  inner.panel = { visible: false, webview: { postMessage: async () => true } };
  inner.ready = true;
  // The client the window already read with: its refresh keeps the sessions it knows.
  inner.client = lemon.service.client;
  const session = {
    id: 7,
    host,
    workspace: host === "local" ? "w1" : "dw1",
    tool: "claude-code",
    control,
    process: { tools: { edit: "allow", bash: "ask", web: "ask" } },
    seq: 10,
  };
  inner.state.sessions = [{ host, session, pending: 0, group: "running" }];
  return { win, inner };
}

const allowBash = { edit: "allow", bash: "allow", web: "ask" } as const;

beforeEach(() => {
  ui.error = [];
  ui.warning = [];
  desktop.calls = [];
  desktop.answer = () => ({});
  desktop.kicks = 0;
  local.calls = [];
  local.answer = () => ({});
  local.polls = 0;
});

describe("the tools message", () => {
  it("is accepted with a session and three choices of allow or ask, and refused otherwise", () => {
    const message = { type: "tools", host: "local", session: 7, tools: allowBash };
    expect(windowMessage(message)).toEqual(message);
    for (const bad of [
      { ...message, session: 0 },
      { ...message, host: "" },
      { ...message, tools: { ...allowBash, bash: "always" } },
      { ...message, tools: { edit: "allow", bash: "ask" } },
    ])
      expect(windowMessage(bad), JSON.stringify(bad)).toBeNull();
  });

  it("calls session.tools on this computer with the session and the choice, then reads the state again", async () => {
    const { win, inner } = windowWith("local");
    const returned = {
      id: 7,
      host: "local",
      workspace: "w1",
      process: { tools: allowBash },
      seq: 11,
    };
    local.answer = (method) => (method === "session.tools" ? returned : {});
    // A key the picker never sends does not reach the host.
    await win.receive({
      type: "tools",
      host: "local",
      session: 7,
      tools: { ...allowBash, extra: "x" },
    });
    expect(writes(local.calls)).toEqual([
      ["session.tools", { session: 7, tools: allowBash, change: expect.any(String) }],
    ]);
    expect(String(local.calls[0]![1].change)).toMatch(/^[A-Za-z0-9_-]{1,80}$/);
    // The returned session replaces the listed one (its newer seq re-reads the selected
    // session), and the host is polled at once.
    expect(inner.summary.get("w1")?.[0]).toEqual(returned);
    expect(local.polls).toBe(1);
    expect(writes(desktop.calls)).toEqual([]);
    expect(ui.error).toEqual([]);
  });

  it("calls session.tools through desktop for a desktop session, and nothing on this computer", async () => {
    const { win } = windowWith("desktop");
    desktop.answer = () => ({ id: 7, process: { tools: allowBash } });
    await win.receive({ type: "tools", host: "desktop", session: 7, tools: allowBash });
    expect(writes(desktop.calls)).toEqual([
      ["session.tools", { session: 7, tools: allowBash, change: expect.any(String) }],
    ]);
    expect(desktop.kicks).toBe(1);
    expect(writes(local.calls)).toEqual([]);
  });

  it("sends nothing for a session the window does not list", async () => {
    const { win } = windowWith("local");
    await win.receive({ type: "tools", host: "local", session: 8, tools: allowBash });
    const remote = windowWith("desktop");
    await remote.win.receive({ type: "tools", host: "desktop", session: 9, tools: allowBash });
    expect(local.calls).toEqual([]);
    expect(desktop.calls).toEqual([]);
  });

  it("shows the host's sentence when the host refuses, on this computer and on desktop", async () => {
    const sentence = "Only a session LEMON drives has a Tools choice.";
    local.answer = () => {
      throw new HostError("invalid", sentence, true);
    };
    desktop.answer = () => {
      throw new HostError("invalid", sentence, true);
    };
    await windowWith("local", "attached").win.receive({
      type: "tools",
      host: "local",
      session: 7,
      tools: allowBash,
    });
    await windowWith("desktop", "attached").win.receive({
      type: "tools",
      host: "desktop",
      session: 7,
      tools: allowBash,
    });
    expect(ui.error).toEqual([
      `LEMON could not complete the action: ${sentence}`,
      `LEMON could not complete the action: ${sentence}`,
    ]);
    expect(local.polls).toBe(0);
    expect(desktop.kicks).toBe(0);
  });
});
