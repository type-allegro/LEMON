// The end of a revert in the Revert tab (docs/extension.md section 13.5): files it left alone are
// named, also when the host stopped while it wrote and finished the revert at its next start, and
// Cancel goes back to Changes.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HostError } from "./client";
import type { Lemon } from "./extension";
import { L10n } from "./l10n";
import { RevertPanels, registerRevert } from "./revert";
import { parseRevertTarget } from "./changes/validate";
import type { ChangeScope, RevertTarget } from "./shared/changes";
import type { Coded } from "./shared/journal";
import type { Language, Messages } from "./shared/l10n";
import type { RevertState, ToWebview } from "./shared/messages";

const ui = vi.hoisted(() => ({
  panels: [] as { posted: unknown[]; send: (message: unknown) => Promise<void> }[],
  said: [] as [string, string][],
  /** What the tab ran, and `closed` where a tab closed. */
  ran: [] as unknown[],
  commands: new Map<string, (arg?: unknown) => Promise<void>>(),
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const nothing = () => ({ dispose() {} });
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
              return nothing();
            },
            postMessage: async (message: unknown) => {
              entry.posted.push(message);
              return true;
            },
          },
          reveal() {},
          onDidChangeViewState: nothing,
          onDidDispose: disposed.event,
          dispose: () => {
            ui.ran.push("closed");
            disposed.fire();
          },
        };
      },
      showInformationMessage: async (text: string) => void ui.said.push(["info", text]),
      showWarningMessage: async (text: string) => void ui.said.push(["warning", text]),
      showErrorMessage: async (text: string) => void ui.said.push(["error", text]),
      registerWebviewPanelSerializer: nothing,
      tabGroups: { all: [] },
      activeTextEditor: undefined,
    },
    workspace: {
      onDidChangeConfiguration: nothing,
      registerTextDocumentContentProvider: nothing,
      getConfiguration: () => ({ get: () => undefined }),
      workspaceFolders: undefined,
      textDocuments: [],
    },
    commands: {
      executeCommand: async (...args: unknown[]) => void ui.ran.push(args),
      registerCommand: (id: string, run: (arg?: unknown) => Promise<void>) => {
        ui.commands.set(id, run);
        return nothing();
      },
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

type Answer = (params: Record<string, unknown>) => unknown;

function setup(answers: Record<string, Answer>, folder = "/w") {
  const changed = new vscode.EventEmitter<void>();
  const calls: [string, Record<string, unknown>][] = [];
  const state = {
    id: "ws-1",
    tree: "",
    folder: { path: folder, name: "w" },
    workspace: { root: folder },
    sessions: new Map(),
    episodeList: () => [
      { id: 14, number: 3 },
      { id: 21, number: 4 },
    ],
  };
  const service = {
    status: "connected",
    reason: "",
    client: {
      call: async (method: string, params: Record<string, unknown>) => {
        calls.push([method, params]);
        const answer = answers[method];
        if (!answer) throw new Error(`not in this test: ${method}`);
        return answer(params);
      },
      onState: () => undefined,
    },
    watchClient: null,
    onDidChange: changed.event,
    stateList: () => [state],
    stateFor: () => state,
    stateByWorkspace: () => state,
    pollNow: () => undefined,
    latency: { rendered: () => undefined },
  };
  const bundle = (language: Language) =>
    JSON.parse(
      readFileSync(join(process.cwd(), "extension/l10n/src", `changes.${language}.json`), "utf8"),
    ) as Messages;
  const lemon = {
    context: { extensionUri: vscode.Uri.file("/ext") },
    log: { line: () => undefined, show: () => undefined },
    l10n: new L10n({
      displayLanguage: () => "en",
      setting: () => "en",
      bundle,
      catalog: () => ({}),
      loaded: () => undefined,
    }),
    service,
  } as unknown as Lemon;
  const status = (value: string) => {
    service.status = value;
    changed.fire();
  };
  return { lemon, calls, status };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const shown = () => {
  const states = (ui.panels[0]!.posted as ToWebview[]).filter((m) => m.type === "state");
  const last = states.at(-1);
  if (!last || last.type !== "state") throw new Error("no state posted");
  return last.state as RevertState;
};
async function press(): Promise<void> {
  const message = { type: "revertApply", preview: "rp-1", digest: "sha256-1", retire: [] };
  await ui.panels[0]!.send(message);
  await settle();
}

async function openTab(lemon: Lemon) {
  await new RevertPanels(lemon).open({ workspace: "ws-1", target: TARGET });
  await settle();
  await ui.panels[0]!.send({ type: "ready" });
  await settle();
}

beforeEach(() => {
  ui.panels = [];
  ui.said = [];
  ui.ran = [];
});

describe("a revert that left files alone", () => {
  const partial = {
    revert: "rv-1",
    files: ["b.txt"],
    session: 2,
    episode: 20,
    partial: ["a.txt"],
    staged: ["b.txt"],
  };

  it("names them in the tab and in the message", async () => {
    const { lemon } = setup({ "revert.preview": () => PREVIEW, "revert.apply": () => partial });
    await openTab(lemon);
    await press();
    expect(shown().stage).toBe("applied");
    expect(shown().result).toEqual({
      files: ["b.txt"],
      episode: 20,
      partial: ["a.txt"],
      staged: ["b.txt"],
    });
    expect(ui.said).toEqual([["warning", "Reverted 1 file. Left as they were: a.txt"]]);
  });

  it("says nothing of them when there are none", async () => {
    const { lemon } = setup({
      "revert.preview": () => PREVIEW,
      "revert.apply": () => ({ revert: "rv-1", files: ["b.txt"], session: 2, episode: 20 }),
    });
    await openTab(lemon);
    await press();
    expect(shown().result).toEqual({ files: ["b.txt"], episode: 20 });
    expect(ui.said).toEqual([["info", "Reverted 1 file."]]);
  });
});

describe("a revert the host applied", () => {
  it("is not sent again when a step after it fails in the window", async () => {
    const { lemon, calls } = setup({
      "revert.preview": () => PREVIEW,
      "revert.apply": () => {
        // A loop would never let this test end.
        if (calls.length > 5) throw new HostError("invalid", "sent again", true);
        return { revert: "rv-1", files: ["b.txt"], session: 2, episode: 20 };
      },
    });
    Object.assign(lemon.service, {
      pollNow: () => {
        throw new Error("the window is going");
      },
    });
    await openTab(lemon);
    await press();
    expect(calls.filter(([method]) => method === "revert.apply")).toHaveLength(1);
    expect(shown().stage).toBe("applied");
  });
});

describe("a host that stopped while it wrote", () => {
  it("is asked for the result of the same change once it is back, and the tab names what was left", async () => {
    let applies = 0;
    const { lemon, calls, status } = setup({
      "revert.preview": () => PREVIEW,
      "revert.apply": () => {
        applies += 1;
        if (applies === 1) {
          status("unreachable");
          throw new HostError("internal", "The host stopped.");
        }
        return { revert: "rv-1", files: ["b.txt"], session: 2, episode: 20, partial: ["a.txt"] };
      },
    });
    await openTab(lemon);
    await press();
    await settle();
    expect(shown().reach?.state).toBe("unreachable");
    // The page is not left at `Reverting…` with nothing under way.
    expect(shown().stage).toBe("rechecked");
    status("connected");
    await settle();
    await settle();
    expect(shown().stage).toBe("applied");
    expect(shown().result?.partial).toEqual(["a.txt"]);
    const changes = calls.filter(([m]) => m === "revert.apply").map(([, p]) => p.change);
    expect(changes).toHaveLength(2);
    expect(new Set(changes).size).toBe(1);
  });

  it("shows a new preview when the host had written nothing", async () => {
    let applies = 0;
    const { lemon, calls, status } = setup({
      "revert.preview": () => PREVIEW,
      "revert.apply": () => {
        applies += 1;
        if (applies === 1) {
          status("unreachable");
          throw new HostError("internal", "The host stopped.");
        }
        throw new HostError("invalid", "Preview again.", true);
      },
    });
    await openTab(lemon);
    await press();
    status("connected");
    await settle();
    await settle();
    expect(shown().stage).toBe("rechecked");
    expect(calls.map(([m]) => m)).toEqual([
      "revert.preview",
      "revert.apply",
      "revert.apply",
      "revert.preview",
    ]);
    // Answered once and for all: it is not sent a third time.
    status("unreachable");
    status("connected");
    await settle();
    expect(calls.filter(([m]) => m === "revert.apply")).toHaveLength(2);
  });
});

describe("Cancel", () => {
  const back = async (
    req: Omit<Parameters<RevertPanels["open"]>[0], "workspace">,
    title: Coded = PREVIEW.title,
  ) => {
    ui.panels = [];
    ui.ran = [];
    const { lemon } = setup({
      "revert.preview": () => ({ ...PREVIEW, target: req.target, title }),
    });
    await new RevertPanels(lemon).open({ workspace: "ws-1", ...req });
    await settle();
    await ui.panels[0]!.send({ type: "ready" });
    await ui.panels[0]!.send({ type: "openTab", tab: "changes", host: "local", workspace: "ws-1" });
    return ui.ran;
  };
  const changes = (scope: ChangeScope | undefined, host = "local") => [
    "closed",
    ["lemon.openChanges", { host, workspace: "ws-1", scope }],
  ];

  it("closes the tab and goes back to the Changes tab the revert was opened from", async () => {
    const scope = { paths: ["src/a.txt"] };
    expect(await back({ target: TARGET, from: "changes", scope })).toEqual(changes(scope));
    const edit = { kind: "edit", event: 7 } as const;
    expect(await back({ target: edit, from: "changes", scope: { session: 3 } })).toEqual(
      changes({ session: 3 }),
    );
  });

  it("shows the changes the revert is about when it was opened elsewhere", async () => {
    const file = { path: "src/a.txt", tree: "" };
    expect(await back({ target: TARGET })).toEqual(changes({ episode: 14 }));
    expect(await back({ target: { kind: "session", session: 3 } })).toEqual(
      changes({ session: 3 }),
    );
    expect(await back({ target: { kind: "run", run: "run-7" } })).toEqual(
      changes({ run: "run-7" }),
    );
    expect(await back({ target: { kind: "file", session: 3, ...file } })).toEqual(
      changes({ session: 3 }),
    );
    expect(await back({ target: { kind: "files", files: [file], episode: 15 } })).toEqual(
      changes({ episode: 15 }),
    );
  });

  it("finds the episode of a single edit by the number in the title", async () => {
    const title = (number: number) => ({
      code: "revert.title.edit",
      args: { number, file: "src/a.txt" },
      text: "Revert edit",
    });
    const target = { kind: "edit", event: 7 } as const;
    expect(await back({ target }, title(4))).toEqual(changes({ episode: 21 }));
    // An episode this window does not know: Changes opens where the person works.
    expect(await back({ target }, title(99))).toEqual(changes(undefined));
  });

  it("goes back to the scope of several sessions that a revert names itself", async () => {
    const file = { path: "src/a.txt", tree: "" };
    for (const scope of [{ since: 5 }, { paths: ["src/a.txt"] }, { node: "m:src" }]) {
      expect(await back({ target: { kind: "file", scope, ...file } })).toEqual(changes(scope));
    }
  });

  it("goes back to the scope of the Changes tab that asked last", async () => {
    const { lemon } = setup({ "revert.preview": () => PREVIEW });
    const panels = new RevertPanels(lemon);
    const from = { workspace: "ws-1", target: TARGET, from: "changes" } as const;
    await panels.open({ ...from, scope: { session: 3 } });
    await panels.open({ ...from, scope: { episode: 14 } });
    expect(ui.panels).toHaveLength(1);
    await ui.panels[0]!.send({ type: "openTab", tab: "changes" });
    expect(ui.ran).toEqual(changes({ episode: 14 }));
  });
});

describe("the target of files that several episodes changed (RV22)", () => {
  const files = { kind: "files", paths: ["a.txt"], tree: "" } as const;

  it("names one scope, and a filter only with it", () => {
    const wide = { ...files, scope: { since: 5 }, who: "codex" };
    expect(parseRevertTarget(wide)).toEqual(wide);
    const several = { kind: "files", files: [{ path: "a", tree: "" }], scope: { node: "m:src" } };
    expect(parseRevertTarget(several)).toEqual(several);
    const hunks = { kind: "hunks", path: "a.txt", tree: "", scope: { paths: ["a.txt"] } };
    expect(parseRevertTarget(hunks)).toEqual(hunks);
    for (const wrong of [
      files,
      { ...files, scope: { episode: 3 } },
      { ...files, scope: {} },
      { ...files, episode: 3, who: "codex" },
      { ...files, scope: { since: 5 }, who: 7 },
    ])
      expect(parseRevertTarget(wrong), JSON.stringify(wrong)).toBeNull();
  });

  it("has a tab of its own for each filter", async () => {
    const { lemon } = setup({ "revert.preview": () => PREVIEW });
    const panels = new RevertPanels(lemon);
    const target = { ...files, paths: ["a.txt"], scope: { since: 5 } };
    await panels.open({ workspace: "ws-1", target });
    await panels.open({ workspace: "ws-1", target: { ...target, who: "codex" } });
    await panels.open({ workspace: "ws-1", target });
    expect(ui.panels).toHaveLength(2);
  });

  it("says that an older host has to be updated, and nothing of it for any other refusal", async () => {
    const said = async (error: Error, target: RevertTarget) => {
      ui.panels = [];
      const { lemon, calls } = setup({
        "revert.preview": () => {
          throw error;
        },
      });
      await new RevertPanels(lemon).open({ workspace: "ws-1", target });
      await settle();
      await ui.panels[0]!.send({ type: "ready" });
      await settle();
      // It is sent as it is: never as the part an older host would take.
      expect(calls.every(([, p]) => p.target === target)).toBe(true);
      const last = (ui.panels[0]!.posted as ToWebview[]).at(-1);
      return last?.type === "unavailable" ? last.reason.code : last?.type;
    };
    const wide = { ...files, paths: ["a.txt"], scope: { since: 5 } };
    const unknown = new HostError("invalid", "The revert target is not valid.", true);
    expect(await said(unknown, wide)).toBe("changes.revert.olderHost");
    expect(await said(unknown, { ...files, paths: ["a.txt"], episode: 3 })).toBe(
      "changes.revert.previewFailed",
    );
    const nothing = new HostError("not_found", "x", true, "revert.refused.nothing");
    expect(await said(nothing, wide)).toBe("changes.revert.previewFailed");
    const lost = new HostError("internal", "The host stopped.");
    expect(await said(lost, wide)).toBe("changes.revert.previewFailed");
  });
});

describe("the revert commands", () => {
  it("open the revert on the computer they name: an ID of desktop is another one here", async () => {
    const { lemon } = setup({ "revert.preview": () => PREVIEW });
    const opened: unknown[] = [];
    const open = vi
      .spyOn(RevertPanels.prototype, "open")
      .mockImplementation(async (req) => void opened.push(req));
    registerRevert(lemon);
    const at = { host: "desktop", workspace: "dw1" };
    const file = { path: "src/a.txt", tree: "" };
    const run = (id: string, arg: object) => ui.commands.get(id)!({ ...at, ...arg });
    await run("lemon.revertEdit", { event: 7 });
    await run("lemon.revertFile", { episode: 7, ...file });
    await run("lemon.revertFile", { session: 7, ...file });
    await run("lemon.revertFile", { run: "run-7", ...file });
    await run("lemon.revertEpisode", { episode: 7 });
    await run("lemon.revertEpisode", { target: { kind: "episode", episode: 7 } });
    await run("lemon.revertSession", { session: 7 });
    await run("lemon.revertRun", { run: "run-7" });
    open.mockRestore();
    expect(opened).toEqual([
      { ...at, target: { kind: "edit", event: 7 } },
      { ...at, target: { kind: "file", episode: 7, ...file } },
      { ...at, target: { kind: "file", session: 7, ...file } },
      { ...at, target: { kind: "file", run: "run-7", ...file } },
      { ...at, target: { kind: "episode", episode: 7 } },
      { ...at, target: { kind: "episode", episode: 7 } },
      { ...at, target: { kind: "session", session: 7 } },
      { ...at, target: { kind: "run", run: "run-7" } },
    ]);
  });
});

describe("Revert File on a file of a worktree", () => {
  it("takes the file of the editor's own folder, not one of the same path in another", async () => {
    const file = (tree: string, episode: number) => ({
      path: "src/a.txt",
      tree,
      edits: [{ event: 1, episode, session: 3 }],
    });
    const { lemon, calls } = setup({
      "revert.preview": () => PREVIEW,
      "changes.list": () => ({ files: [file("../wt", 7), file("", 8)], groups: [], totals: {} }),
    });
    registerRevert(lemon);
    await ui.commands.get("lemon.revertFile")!(vscode.Uri.file("/w/src/a.txt"));
    await settle();
    expect(calls.at(-1)).toEqual([
      "revert.preview",
      {
        workspace: "ws-1",
        target: { kind: "file", episode: 8, path: "src/a.txt", tree: "" },
      },
    ]);
  });
});
