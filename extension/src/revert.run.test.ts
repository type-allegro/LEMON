// `lemon.revertRun` with no Run named (docs/extension.md sections 13.7 and 14.7): it offers the
// applied Runs of this computer and of desktop in the list of the other Run commands, and the
// preview and the revert go to the computer the Run is on.
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Lemon } from "./extension";
import { registerRevert } from "./revert";

interface Item {
  label: string;
}
const ui = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  lists: [] as { labels: string[]; placeHolder: string }[],
  /** The item of each list in turn that the person takes. */
  takes: [] as string[],
  told: [] as string[],
  panels: [] as { title: string; send: (message: unknown) => Promise<void> }[],
  link: "connected",
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const say = async (text: string) => void ui.told.push(text);
  return {
    ...actual,
    commands: {
      registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
        ui.handlers.set(id, handler);
        return { dispose() {} };
      },
      executeCommand: async () => undefined,
    },
    ViewColumn: { Active: -1, One: 1 },
    window: {
      ...actual.window,
      registerWebviewPanelSerializer: () => ({ dispose() {} }),
      createWebviewPanel: (_type: string, title: string) => {
        const listeners: ((message: unknown) => unknown)[] = [];
        const panel = {
          title,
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
            postMessage: async () => true,
          },
          reveal() {},
          onDidChangeViewState: () => ({ dispose() {} }),
          onDidDispose: () => ({ dispose() {} }),
          dispose() {},
        };
        ui.panels.push({
          get title() {
            return panel.title;
          },
          send: async (message) => {
            for (const listener of listeners) await listener(message);
          },
        });
        return panel;
      },
      showQuickPick: async (items: Item[], options: { placeHolder: string }) => {
        ui.lists.push({
          labels: items.map((item) => item.label),
          placeHolder: options.placeHolder,
        });
        const take = ui.takes.shift();
        return items.find((item) => item.label === take);
      },
      showInformationMessage: say,
      showWarningMessage: say,
      showErrorMessage: say,
      tabGroups: { all: [] },
      activeTextEditor: undefined,
    },
    workspace: {
      registerTextDocumentContentProvider: () => ({ dispose() {} }),
      getConfiguration: () => ({ get: () => undefined }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
      workspaceFolders: undefined,
      textDocuments: [],
    },
  };
});

const calls: string[] = [];
const run = (id: string, number: number, title: string, applied: unknown) => ({
  id,
  number,
  title,
  applied,
  state: applied ? "approved" : "verified",
  agents: [{ letter: "a", tool: "codex" }],
});
/** A host that has the Runs, and previews and reverts one of them. */
const host = (name: string, runs: () => unknown[]) => async (method: string, params: object) => {
  if (method === "coderun.list") {
    calls.push(`${name} coderun.list`);
    return { runs: runs() };
  }
  calls.push(`${name} ${method} ${JSON.stringify((params as { target?: unknown }).target ?? {})}`);
  if (method === "revert.preview")
    return {
      id: "rp-1",
      digest: "sha256-1",
      target: (params as { target: unknown }).target,
      title: { code: "revert.title.run", args: { number: 3 }, text: "Run #3" },
      ok: true,
      refusal: null,
      pause: null,
      files: [],
      also: [],
      ways: [],
    };
  if (method === "revert.apply") return { files: [], episode: 9 };
  throw new Error(`not in this test: ${method}`);
};
const near = { list: [] as unknown[] };

vi.mock("./remote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./remote")>();
  return {
    ...actual,
    activeRemote: () => ({
      link: { state: ui.link },
      client: () => ({
        call: host("desktop", () => [
          run("cr-open", 4, "Not applied yet", null),
          run("cr-far", 3, "Sort the notes", { files: [] }),
        ]),
      }),
      workspaces: () => [
        { host: "desktop", workspace: { id: "dw1", root: "/home/ada/notes", name: "notes" } },
      ],
      workspace: () => undefined,
    }),
    onDidChangeRemote: () => ({ dispose() {} }),
  };
});

async function revertRun(): Promise<void> {
  const lemon = {
    context: { extensionUri: vscode.Uri.file("/ext") },
    log: { line: () => undefined },
    l10n: {
      language: "en",
      catalog: () => ({}),
      t: (key: string, args: Record<string, unknown> = {}) =>
        [key, ...Object.values(args)].join("|"),
      onDidChange: () => ({ dispose() {} }),
    },
    service: {
      status: "connected",
      client: { call: host("local", () => near.list), onState: () => undefined },
      stateList: () => [
        { id: "w1", folder: { name: "expense-cli", path: "C:/work/expense-cli" }, sessions: [] },
      ],
      stateByWorkspace: () => undefined,
      onDidChange: () => ({ dispose() {} }),
      pollNow: () => undefined,
    },
  } as unknown as Lemon;
  ui.handlers.clear();
  registerRevert(lemon);
  await ui.handlers.get("lemon.revertRun")!();
  await new Promise((done) => setTimeout(done, 0));
}

beforeEach(() => {
  ui.lists = [];
  ui.takes = [];
  ui.told = [];
  ui.panels = [];
  ui.link = "connected";
  near.list = [run("cr-near", 1, "Round the total", { files: [] })];
  calls.length = 0;
});

describe("lemon.revertRun with no Run named", () => {
  it("offers the applied Runs of desktop, and previews and reverts the chosen one there", async () => {
    const far = "remote.tabTitle|runs.pick.label|3|Sort the notes";
    ui.takes = ["remote.tabTitle|notes", far];
    await revertRun();
    expect(ui.lists).toEqual([
      { labels: ["expense-cli", "remote.tabTitle|notes"], placeHolder: "runs.pickWorkspace" },
      { labels: [far], placeHolder: "changes.revert.pickRun" },
    ]);
    expect(ui.panels).toHaveLength(1);
    expect(ui.panels[0]!.title).toMatch(/^remote\.tabTitle\|/);
    await ui.panels[0]!.send({ type: "ready" });
    await ui.panels[0]!.send({
      type: "revertApply",
      preview: "rp-1",
      digest: "sha256-1",
      retire: [],
    });
    expect(calls).toEqual([
      "desktop coderun.list",
      'desktop revert.preview {"kind":"run","run":"cr-far"}',
      "desktop revert.apply {}",
    ]);
  });

  it("reverts a Run of this computer here", async () => {
    ui.takes = ["expense-cli", "runs.pick.label|1|Round the total"];
    await revertRun();
    expect(calls).toEqual([
      "local coderun.list",
      'local revert.preview {"kind":"run","run":"cr-near"}',
    ]);
  });

  it("says that there is none to revert, and that desktop's are not listed while it is away", async () => {
    ui.link = "lost";
    near.list = [run("cr-open", 2, "Not applied yet", null)];
    await revertRun();
    expect(ui.lists).toEqual([]);
    expect(ui.panels).toEqual([]);
    expect(calls).toEqual(["local coderun.list"]);
    expect(ui.told).toEqual(["changes.revert.noRun runs.pick.away"]);
  });
});
