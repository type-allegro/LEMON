// The Revert tab after its preview failed (docs/extension.md sections 6.10 and 13.5, G8-MAPPOL-3
// round 2): the page shows that the revert preview could not be shown, and its Try again posts
// `ready`. With no preview shown and the last one failed, `ready` asks the host for the same preview
// again; a tab with a preview resends it and asks nothing.
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Lemon } from "./extension";
import { L10n } from "./l10n";
import { RevertPanels } from "./revert";
import type { ToWebview } from "./shared/messages";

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

const TARGET = { kind: "episode", episode: 14 } as const;
const PREVIEW = {
  id: "rp-1",
  digest: "sha256-1",
  target: TARGET,
  title: { code: "revert.title.episode", args: { number: 14, title: "Limits" }, text: "Limits" },
  ok: true,
  refusal: null,
  pause: null,
  files: [],
  also: [],
  ways: [],
};

/** This computer's host, answering `revert.preview` with an error `failures` times, then the preview. */
function setup(failures: number) {
  const calls: { method: string; params: unknown }[] = [];
  let left = failures;
  const changed = new vscode.EventEmitter<void>();
  const service = {
    status: "connected",
    reason: "",
    client: {
      call: async (method: string, params: unknown) => {
        calls.push({ method, params });
        if (method !== "revert.preview") throw new Error(`not in this test: ${method}`);
        if (left > 0) {
          left -= 1;
          throw new Error("the journal is busy");
        }
        return PREVIEW;
      },
      onState: () => undefined,
    },
    watchClient: null,
    onDidChange: changed.event,
    stateList: () => [],
    stateByWorkspace: () => undefined,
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
  return { lemon, calls };
}

/** What the tab posted that shows something: its states and its `unavailable`. */
const shown = () =>
  (ui.panels[0]!.posted as ToWebview[]).filter(
    (m) => m.type === "state" || m.type === "unavailable",
  );

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  ui.panels = [];
});

describe("Try again in the Revert tab", () => {
  it("asks for the same preview again after it failed, and shows it once the host gives it", async () => {
    const { lemon, calls } = setup(2);
    await new RevertPanels(lemon).open({ workspace: "ws-1", target: TARGET });
    await settle();
    // The first preview failed before the page was ready: ready asks again, which fails too.
    await ui.panels[0]!.send({ type: "ready" });
    await settle();
    expect(shown().at(-1)).toMatchObject({
      type: "unavailable",
      reason: { code: "changes.revert.previewFailed", args: { message: "the journal is busy" } },
    });
    // Try again posts ready: the same request, and now the preview.
    await ui.panels[0]!.send({ type: "ready" });
    await settle();
    expect(shown().at(-1)).toMatchObject({ type: "state", state: { preview: { id: "rp-1" } } });
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call).toEqual({
        method: "revert.preview",
        params: { workspace: "ws-1", target: TARGET },
      });
    }
  });

  it("resends the preview it shows and asks the host nothing", async () => {
    const { lemon, calls } = setup(0);
    await new RevertPanels(lemon).open({ workspace: "ws-1", target: TARGET });
    await ui.panels[0]!.send({ type: "ready" });
    await settle();
    expect(calls).toHaveLength(1);
    await ui.panels[0]!.send({ type: "ready" });
    await settle();
    expect(calls).toHaveLength(1);
    expect(shown().at(-1)).toMatchObject({ type: "state", state: { preview: { id: "rp-1" } } });
  });
});
