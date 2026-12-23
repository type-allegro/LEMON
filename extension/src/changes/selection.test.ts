// What the Changes tab acts on (docs/extension.md sections 13.1 and 13.3): the selection the page
// shows, the file the person chose, the session selected in LEMON's window, and one combined diff.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { episode, session } from "../../test/fixtures";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import { MAX_REVERT_FILES, type ChangeFile, type RevertTarget } from "../shared/changes";
import type { CodeRun } from "../shared/coderun";
import type { Language, Messages } from "../shared/l10n";
import type { ChangesState } from "../shared/messages";
import { ChangesPanels, changesDiffContent, runSummary, turnTitle } from "./changesPanel";
import { registerChanges } from "./index";
import { parseRevertTarget } from "./validate";

const ui = vi.hoisted(() => ({
  panels: [] as { posted: unknown[]; send: (message: unknown) => Promise<void> }[],
  executed: [] as unknown[][],
  opened: [] as string[],
  said: [] as string[],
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
          active: true,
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
          dispose: () => disposed.fire(),
        };
      },
      createTreeView: () => ({ onDidChangeVisibility: nothing, dispose() {} }),
      registerWebviewPanelSerializer: nothing,
      showInformationMessage: async (text: string) => void ui.said.push(text),
      showTextDocument: async () => undefined,
      activeTextEditor: undefined,
    },
    workspace: {
      ...actual.workspace,
      registerTextDocumentContentProvider: nothing,
      openTextDocument: async (uri: { fsPath: string }) => {
        ui.opened.push(uri.fsPath.replace(/\\/g, "/").replace(/^[A-Za-z]:/, ""));
        return {};
      },
    },
    commands: {
      ...actual.commands,
      executeCommand: async (...args: unknown[]) => void ui.executed.push(args),
      registerCommand: (id: string, run: (arg?: unknown) => Promise<void>) => {
        ui.commands.set(id, run);
        return nothing();
      },
    },
    ViewColumn: { Active: -1, One: 1 },
  };
});

const coded = (code: string, args = {}) => ({ code, args, text: code });

function file(path: string, over: Partial<ChangeFile> = {}, edits = [21]): ChangeFile {
  return {
    path,
    tree: "",
    status: "modified",
    added: 1,
    removed: 0,
    base: 1,
    head: 1 + edits.length,
    edits: edits.map((ep, i) => ({
      event: 100 + i,
      at: 1000 + i,
      actor: "claude-code",
      tool: "claude-code",
      session: 5,
      episode: ep,
      number: 1,
      step: null,
      instruction: "Write the orders report.",
      via: null,
      confidence: null,
      added: 1,
      removed: 0,
      version: 2 + i,
      revertable: true,
    })),
    verification: { then: "none", now: "none", text: coded("changes.check.none") },
    confidence: { level: "exact", percent: null, reason: coded("confidence.exact.hook") },
    revertable: true,
    ...over,
  } as ChangeFile;
}

interface World {
  files: ChangeFile[];
  texts?: { baseText: string | null; headText: string | null };
  selected?: { host: string; workspace: string; session: number } | null;
}

function setup({ files, texts, selected }: World) {
  const calls: [string, Record<string, unknown>][] = [];
  const memento = () => ({ get: () => undefined, update: async () => undefined, keys: () => [] });
  const state = {
    id: "w1",
    folder: { path: "/work/app", name: "app" },
    workspace: { root: "/work/app" },
    // Cursor's session is the one that did something last.
    sessions: new Map([
      [5, session({ id: 5, title: "Orders report", episodes: [21, 22, 23], updated: 10 })],
      [6, session({ id: 6, actor: "cursor", title: "Docs", episodes: [31], updated: 99 })],
    ]),
    episodes: new Map(
      (
        [
          [21, 5, 1, 1],
          [22, 5, 2, 2],
          [23, 5, 3, 0],
          [31, 6, 4, 1],
        ] as const
      ).map(([id, of, number, edits]) => [
        id,
        episode({ id, number, session: of, ended: id, counts: { edits } as never }),
      ]),
    ),
    episodeList: () => [],
  };
  const call = async (method: string, params: Record<string, unknown>) => {
    calls.push([method, params]);
    if (method === "changes.list") return { files, groups: [], totals: { files: files.length } };
    if (method === "changes.file") {
      const named = files.find((f) => (f.tree ? `${f.tree}/${f.path}` : f.path) === params.path);
      return { ...named, baseText: "a\n", headText: "b\n", ...texts };
    }
    throw new Error(`not in this test: ${method}`);
  };
  const bundle = (language: Language) =>
    Object.assign(
      {},
      ...["changes", "editor"].map((area) =>
        JSON.parse(
          readFileSync(
            join(process.cwd(), "extension/l10n/src", `${area}.${language}.json`),
            "utf8",
          ),
        ),
      ),
    ) as Messages;
  const lemon = {
    context: {
      extensionUri: vscode.Uri.file("/ext"),
      globalState: memento(),
      workspaceState: memento(),
    },
    log: { line: () => undefined },
    l10n: new L10n({
      displayLanguage: () => "en",
      setting: () => "en",
      bundle,
      catalog: () => ({}),
      loaded: () => undefined,
    }),
    selectedSession: () => selected ?? null,
    service: {
      status: "connected",
      log: { line: () => undefined },
      client: { call, onState: () => undefined },
      watchClient: null,
      journal: { call },
      stateList: () => [state],
      stateByWorkspace: () => state,
      onDidChange: () => ({ dispose() {} }),
      pollNow: () => undefined,
      latency: { rendered: () => undefined },
    },
  } as unknown as Lemon;
  return { lemon, calls };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function shown(): Promise<ChangesState> {
  return vi.waitFor(() => {
    const posted = ui.panels[0]!.posted.filter(
      (m): m is { type: "state"; state: ChangesState } => (m as { type?: string }).type === "state",
    );
    expect(posted.length).toBeGreaterThan(0);
    return posted.at(-1)!.state;
  });
}

async function openTab(world: World, reverts: RevertTarget[] = []) {
  const made = setup(world);
  const panels = new ChangesPanels(made.lemon, {
    openRevert: async (req) => {
      // The scope Cancel in the Revert tab comes back to.
      expect(req.scope).toEqual({ session: 5 });
      reverts.push(req.target);
    },
  });
  await panels.open({ workspace: "w1", scope: { session: 5 } });
  await ui.panels[0]!.send({ type: "ready" });
  await shown();
  return { ...made, panels };
}

/** Sends a message and waits until the tab did what it does with it. */
async function send(message: object): Promise<void> {
  await ui.panels[0]!.send(message);
  await settle();
}
const choose = (message: object) => send({ type: "changes", scope: { session: 5 }, ...message });

beforeEach(() => {
  ui.said = [];
  ui.panels = [];
  ui.executed = [];
  ui.opened = [];
});

describe("the selection", () => {
  const files = Array.from({ length: 700 }, (_, i) => file(`f${i}.txt`));

  it("takes more than 500 files, and never keeps an earlier one in force", async () => {
    const reverts: RevertTarget[] = [];
    await openTab({ files }, reverts);
    expect((await shown()).checked).toHaveLength(700);
    const paths = files.slice(1).map((f) => f.path);
    await choose({ checked: paths });
    expect((await shown()).checked).toEqual(paths);
    await send({
      type: "revertPreview",
      target: { kind: "files", session: 5, paths, tree: "" },
    });
    expect(reverts).toEqual([{ kind: "files", session: 5, paths, tree: "" }]);
  });

  it("holds only files the tab lists", async () => {
    await openTab({ files: files.slice(0, 3) });
    await choose({ checked: ["f1.txt", "gone.txt", 7, "f2.txt"] });
    expect((await shown()).checked).toEqual(["f1.txt", "f2.txt"]);
  });

  it("a target names at most as many files as the host takes, each with its own tree", () => {
    const paths = Array.from({ length: MAX_REVERT_FILES + 1 }, (_, i) => `f${i}`);
    const of = (n: number) => ({ kind: "files", session: 5, paths: paths.slice(0, n), tree: "" });
    expect(parseRevertTarget(of(MAX_REVERT_FILES))).toEqual(of(MAX_REVERT_FILES));
    expect(parseRevertTarget(of(MAX_REVERT_FILES + 1))).toBeNull();
    const two = {
      kind: "files",
      session: 5,
      files: [
        { path: "a.txt", tree: "" },
        { path: "a.txt", tree: "../wt" },
      ],
    };
    expect(parseRevertTarget(two)).toEqual(two);
    expect(parseRevertTarget({ ...two, tree: "" })).toBeNull();
    expect(parseRevertTarget({ ...two, paths: ["a.txt"] })).toBeNull();
    expect(parseRevertTarget({ ...two, files: [{ path: "a.txt" }] })).toBeNull();
    expect(parseRevertTarget({ ...two, files: [] })).toBeNull();
    expect(parseRevertTarget({ kind: "files", files: two.files })).toBeNull();
  });
});

describe("two files of the same path", () => {
  const files = [file("a.txt", { tree: "../wt" }), file("a.txt")];

  it("the one the person chose is shown", async () => {
    const { calls } = await openTab({ files });
    await choose({ file: "a.txt" });
    expect((await shown()).selected?.tree).toBe("");
    await choose({ file: "../wt/a.txt" });
    expect((await shown()).selected?.tree).toBe("../wt");
    const asked = calls.filter(([m]) => m === "changes.file").map(([, p]) => p.path);
    expect(asked.slice(-2)).toEqual(["a.txt", "../wt/a.txt"]);
  });

  it("Open file opens the one of its own folder, and nothing the tab does not list", async () => {
    await openTab({ files });
    await send({ type: "openFile", tree: "../wt", path: "a.txt" });
    await send({ type: "openFile", tree: "", path: "a.txt" });
    await send({ type: "openFile", tree: "../other", path: "a.txt" });
    await send({ type: "openFile", tree: "../wt", path: "../../secret.txt" });
    expect(ui.opened).toEqual(["/work/wt/a.txt", "/work/app/a.txt"]);
  });
});

describe("Open diff editor", () => {
  it("of a file with several edits compares what the scope found with what it left", async () => {
    await openTab({
      files: [file("src/a.txt", {}, [21, 22])],
      texts: { baseText: "before both\n", headText: "after both\n" },
    });
    await send({ type: "showDiff", version: 3 });
    const [command, left, right, title] = ui.executed.at(-1) as [
      string,
      vscode.Uri,
      vscode.Uri,
      string,
    ];
    expect(command).toBe("vscode.diff");

    expect(changesDiffContent.provideTextDocumentContent(left)).toBe("before both\n");
    expect(changesDiffContent.provideTextDocumentContent(right)).toBe("after both\n");
    // The file's name keeps its language in the editor.
    expect(left.path.endsWith("/src/a.txt")).toBe(true);
    expect(title).toContain("a.txt");
  });

  it("never puts an empty side in the place of a content LEMON does not have", async () => {
    const NEVER =
      "LEMON did not record this file's content before the change, so there is no diff.";
    const KEPT = "LEMON keeps only a fingerprint of this file";
    for (const [over, texts, said] of [
      [{ base: null }, { baseText: null, headText: "after\n" }, NEVER],
      [{ base: null, status: "deleted" }, { baseText: null, headText: null }, NEVER],
      [{ base: 1 }, { baseText: null, headText: "after\n" }, KEPT],
      [{ base: 1 }, { baseText: "before\n", headText: null }, KEPT],
    ] as const) {
      ui.said = [];
      ui.panels = [];
      ui.executed = [];
      await openTab({ files: [file("src/a.txt", over, [21, 22])], texts });
      await send({ type: "showDiff", version: 3 });
      expect(ui.said).toEqual([expect.stringContaining(said)]);
      expect(ui.executed.map(([command]) => command)).not.toContain("vscode.diff");
    }
    // A file that was made or taken away has one side, and that is its diff.
    for (const [status, texts] of [
      ["added", { baseText: null, headText: "after\n" }],
      ["deleted", { baseText: "before\n", headText: null }],
    ] as const) {
      ui.panels = [];
      await openTab({ files: [file("src/a.txt", { status, base: null }, [21, 22])], texts });
      await send({ type: "showDiff", version: 3 });
      const [command, left, right] = ui.executed.at(-1) as [string, vscode.Uri, vscode.Uri];
      expect(command).toBe("vscode.diff");
      expect(changesDiffContent.provideTextDocumentContent(left)).toBe(texts.baseText ?? "");
      expect(changesDiffContent.provideTextDocumentContent(right)).toBe(texts.headText ?? "");
    }
  });

  it("of a file with one edit is the diff of its version, as before", async () => {
    await openTab({ files: [file("src/a.txt")] });
    await send({ type: "showDiff", version: 2 });
    expect(ui.executed.at(-1)).toEqual(["lemon.showDiff", 2, "w1"]);
  });
});

describe("LEMON: Open Changes from the palette", () => {
  const open = async (selected: World["selected"]) => {
    const { lemon, calls } = setup({ files: [file("a.txt")], selected });
    const parts = registerChanges(lemon);
    await settle();
    await ui.commands.get("lemon.openChanges")!();
    await settle();
    await send({ type: "ready" });
    const scope = calls.filter(([m]) => m === "changes.file").at(-1)![1].scope;
    const state = await shown();
    for (const part of parts) part.dispose();
    return { scope, state };
  };

  it("opens the session selected in LEMON's window, at its newest turn that changed a file", async () => {
    const { scope, state } = await open({ host: "local", workspace: "w1", session: 5 });
    expect(scope).toEqual({ episode: 22 });
    // The first line names the agent and the session, not only the turn's prompt.
    expect(state.summary.args).toMatchObject({
      tool: "Claude Code",
      title: "Orders report · Write the orders report",
    });
  });

  it("opens the most active session when none is selected", async () => {
    expect((await open(null)).scope).toEqual({ episode: 31 });
  });
});

describe("the first line", () => {
  it("says the instruction once, also when the session's title is a cut or plain copy of it", () => {
    const turn =
      "npm test fails: the total of 0.10 and 0.20 is not 0.30. Before you change code, call report_step.\n\nThen fix it.";
    const said =
      "npm test fails: the total of 0.10 and 0.20 is not 0.30. Before you change code, call report_step. Then fix it";
    // Cut after a whole word, as the host cuts a title; the whole first line; the same text.
    for (const title of [
      "npm test fails: the total of 0.10 and 0.20 is not 0.30. Before you change code…",
      "npm test fails: the total of 0.10 and 0.20 is not 0.30. Before you change code, call report_step.",
      turn,
    ])
      expect(turnTitle(title, turn)).toBe(said);
    // A title has lost the Markdown and the doubled spaces of the instruction.
    expect(
      turnTitle(
        "Read the plan and fix total() in…",
        "Read [the plan](p.md)  and **fix** `total()` in src",
      ),
    ).toBe("Read the plan and fix total() in src");
  });

  it("names the session too by a title that is not the instruction's", () => {
    // One a person gave, and the cut title of the session's first instruction in a later turn.
    expect(turnTitle("Orders report", "Write the orders report.")).toBe(
      "Orders report · Write the orders report",
    );
    expect(turnTitle("npm test fails: the total…", "Also keep the format.")).toBe(
      "npm test fails: the total… · Also keep the format",
    );
    expect(turnTitle("", "Also keep the format.")).toBe("Also keep the format");
    expect(turnTitle("…", "Also keep the format.")).toBe("Also keep the format");
  });

  it("does not keep the full stop of a Run's title before its separator (N5-P2-23)", () => {
    const run = (title: string) =>
      ({
        number: 7,
        title,
        agents: [{ tool: "claude-code", letter: "a" }],
        base: { head: "b9e65df0", branch: "main" },
        merge: { state: "merged", commit: "c0ffee00", conflicts: [] },
        applied: null,
      }) as unknown as CodeRun;
    const l10n = { t: (key: string) => key };
    expect(runSummary(run("Track budget."), l10n).args.title).toBe("Track budget");
    expect(runSummary(run("Track budget..."), l10n).args.title).toBe("Track budget...");
    expect(runSummary(run("Track budget"), l10n).text).toContain("· Track budget ·");
  });
});
