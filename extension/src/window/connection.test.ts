// The session connection of a window (docs/extension.md section 2.3): it opens once the page has
// its first state, without a Start, and the page waits for nothing of it.
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SessionCalls, type HostClient } from "../client";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import { SessionWindow } from "./index";

const ui = vi.hoisted(() => ({
  /** What happened, in its order: the messages to the page and the connections made. */
  seen: [] as string[],
  said: [] as string[],
  send: (async () => undefined) as (message: unknown) => Promise<void>,
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const nothing = () => ({ dispose() {} });
  const say = async (text: string) => void ui.said.push(text);
  return {
    ...actual,
    window: {
      ...actual.window,
      createWebviewPanel: () => ({
        title: "",
        visible: true,
        webview: {
          options: {},
          html: "",
          cspSource: "vscode-webview:",
          asWebviewUri: (uri: unknown) => uri,
          onDidReceiveMessage: (listener: (message: unknown) => Promise<void>) => {
            ui.send = async (message) => void (await listener(message));
            return { dispose() {} };
          },
          postMessage: async (message: { type: string }) => ui.seen.push(message.type) > 0,
        },
        reveal() {},
        onDidChangeViewState: nothing,
        onDidDispose: nothing,
        dispose() {},
      }),
      showErrorMessage: say,
      showWarningMessage: say,
      tabGroups: { all: [] },
      activeTextEditor: undefined,
    },
    workspace: {
      onDidChangeConfiguration: nothing,
      getConfiguration: () => ({ get: () => undefined }),
      workspaceFolders: undefined,
      textDocuments: [],
    },
    commands: { executeCommand: async () => undefined, registerCommand: nothing },
    ViewColumn: { Active: -1, One: 1 },
  };
});

function setup(status: string, hello: () => Promise<unknown>) {
  const sent: string[] = [];
  const make = () => {
    ui.seen.push("connection");
    return {
      call: async (method: string) => {
        if (method === "hello") return hello();
        sent.push(method);
        return { session: 1 };
      },
      close: async () => undefined,
    } as unknown as HostClient;
  };
  const client = { call: async () => ({ sessions: [] }), onState: () => undefined };
  const sessionCalls = new SessionCalls(client as unknown as HostClient, make);
  const memento = { keys: () => [], get: (_: string, or?: unknown) => or, update: async () => {} };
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
    service: {
      status,
      reason: "",
      client,
      watchClient: null,
      sessionCalls,
      onDidChange: () => ({ dispose() {} }),
      stateList: () => [],
      stateByWorkspace: () => undefined,
      pollNow: () => undefined,
      latency: { rendered: () => undefined },
    },
  } as unknown as Lemon;
  return { win: new SessionWindow(lemon), sessionCalls, sent };
}

beforeEach(() => {
  ui.seen = [];
  ui.said = [];
});

describe("the session connection of a window", () => {
  it("opens after the first state was sent, without a Start, and once", async () => {
    // A connection that never answers holds no page back.
    const { win } = setup("connected", () => new Promise(() => undefined));
    win.open();
    expect(ui.seen).toEqual([]);
    await ui.send({ type: "ready" });
    await win.refresh();
    await win.refresh();
    expect(ui.seen.slice(0, 4)).toEqual(["init", "state", "connection", "state"]);
    expect(ui.seen.filter((what) => what === "connection")).toHaveLength(1);
    expect(ui.said).toEqual([]);
  });

  it("says nothing when it does not open, and the first Start opens one", async () => {
    let fails = true;
    const { win, sessionCalls, sent } = setup("connected", async () => {
      if (fails) throw new Error("The connection to the host closed (exit 1).");
      return {};
    });
    win.open();
    await ui.send({ type: "ready" });
    await win.refresh();
    expect(ui.said).toEqual([]);
    fails = false;
    await expect(sessionCalls.call("session.start", { change: "a" })).resolves.toEqual({
      session: 1,
    });
    expect(sent).toEqual(["session.start"]);
    expect(ui.seen.filter((what) => what === "connection")).toHaveLength(2);
  });

  it("does not open while the host is not connected", async () => {
    const { win } = setup("unreachable", async () => ({}));
    win.open();
    await ui.send({ type: "ready" });
    await win.refresh();
    expect(ui.seen).toContain("init");
    expect(ui.seen).not.toContain("connection");
  });
});
