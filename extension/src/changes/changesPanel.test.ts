// The summary of a Run's Changes tab (docs/extension.md section 13.1): whether the Run was applied
// is written from the extension bundle, in English and in Korean, never as its key.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { describe, expect, it, vi } from "vitest";
import { NOW, episode, event, session } from "../../test/fixtures";
import { HostError } from "../client";
import { L10n } from "../l10n";
import type { ChangeEdit, ChangeFile } from "../shared/changes";
import type { CodeRun } from "../shared/coderun";
import type { Language, Messages } from "../shared/l10n";
import type { ChangesState } from "../shared/messages";
import type { PlanItem, Step } from "../shared/session";
import type { Lemon } from "../extension";
import type { JournalEvent, Session } from "../shared/journal";
import {
  CHECK_OUTPUT_LINES,
  ChangesPanels,
  failedChecksOf,
  outputTail,
  runSummary,
  scopeTabTitle,
} from "./changesPanel";

/** The webview panels the Changes tab made: what each was posted, and a way to send it a message. */
const ui = vi.hoisted(() => ({
  panels: [] as {
    posted: unknown[];
    send: (message: unknown) => Promise<void>;
    close: () => void;
  }[],
  /** The commands the tab ran, with their arguments. */
  executed: [] as unknown[][],
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    window: {
      ...actual.window,
      createWebviewPanel: (_type: string, title: string) => {
        const listeners: ((message: unknown) => unknown)[] = [];
        const disposed = new actual.EventEmitter<void>();
        let closed = false;
        /** VS Code throws at any use of a closed panel. */
        const open = <T>(value: T): T => {
          if (closed) throw new Error("Webview is disposed");
          return value;
        };
        const entry = {
          posted: [] as unknown[],
          send: async (message: unknown) => {
            for (const listener of listeners) await listener(message);
          },
          close: () => {
            closed = true;
            disposed.fire();
          },
        };
        ui.panels.push(entry);
        return {
          get title() {
            return open(title);
          },
          set title(value: string) {
            title = open(value);
          },
          get visible() {
            return open(true);
          },
          get active() {
            return open(true);
          },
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
          dispose: entry.close,
        };
      },
    },
    commands: {
      ...actual.commands,
      executeCommand: async (...args: unknown[]) => {
        ui.executed.push(args);
        return undefined;
      },
    },
    ViewColumn: { Active: -1, One: 1, Two: 2 },
  };
});

const bundle = (language: Language): Messages =>
  Object.assign(
    {},
    ...["changes", "run", "title"].map(
      (area) =>
        JSON.parse(
          readFileSync(
            join(process.cwd(), "extension/l10n/src", `${area}.${language}.json`),
            "utf8",
          ),
        ) as Messages,
    ),
  ) as Messages;

const l10n = (language: Language) =>
  new L10n({
    displayLanguage: () => "en",
    setting: () => language,
    bundle,
    catalog: () => ({}),
    loaded: () => undefined,
  });

const run = (applied: boolean) =>
  ({
    number: 7,
    state: applied ? "approved" : "verified",
    merge: { commit: "fedcba9876543210" },
    title: "Add one synthetic file each",
    agents: [
      { tool: "claude-code", letter: "A" },
      { tool: "codex", letter: "B" },
    ],
    base: {
      head: "b9e65dfffb80b86509a06a955716e8592425e459",
      commit: "0123456789abcdef",
      branch: "main",
    },
    applied,
  }) as unknown as CodeRun;

describe("runSummary", () => {
  it("says the title in plain words", () => {
    const marked = { ...run(true), title: "**Accept** `dd.mm.yyyy` dates." };
    expect(runSummary(marked, l10n("en")).args.title).toBe("Accept dd.mm.yyyy dates");
  });

  it.each([
    { language: "en" as const, applied: true, text: "applied to main" },
    { language: "en" as const, applied: false, text: "nothing applied yet" },
    { language: "ko" as const, applied: true, text: "main에 적용됨" },
    { language: "ko" as const, applied: false, text: "아직 적용되지 않음" },
  ])("says $text for a Run applied: $applied in $language", ({ language, applied, text }) => {
    const summary = runSummary(run(applied), l10n(language));
    expect(summary.code).toBe("changes.summary.run");
    expect(summary.args).toMatchObject({
      number: 7,
      agents:
        language === "en"
          ? "Claude Code (worktree A), Codex (worktree B)"
          : "Claude Code(작업 트리 A), Codex(작업 트리 B)",
      branch: "main",
      // The commit the branch was at, not the snapshot commit LEMON made of the folder.
      commit: "b9e65df",
      applied: text,
    });
    expect(summary.text).not.toContain("changes.summary");
    expect(summary.text).toContain("against main at b9e65df");
  });

  it.each([
    { language: "en" as const, detached: "a detached HEAD" },
    { language: "ko" as const, detached: "분리된 HEAD" },
  ])("names a detached HEAD in $language, never a hash as the branch", ({ language, detached }) => {
    const detachedRun = run(false);
    detachedRun.base.branch = null;
    const summary = runSummary(detachedRun, l10n(language));
    expect(summary.args).toMatchObject({ branch: detached, commit: "b9e65df" });
  });
});

describe("runSummary of a Run that ended or has no merged result yet (section 13.1)", () => {
  const said = (change: object, language: Language = "en") =>
    runSummary({ ...run(false), ...change } as CodeRun, l10n(language));

  it("names the branch it was applied to and how many files were left out", () => {
    const base = { ...run(true).base, branch: "feature/orders" };
    expect(said({ base, applied: { files: ["a"], rest: [] } }).args.applied).toBe(
      "applied to feature/orders",
    );
    const part = { base, applied: { files: ["a"], rest: ["b", "c"] } };
    expect(said(part).args.applied).toBe("applied to feature/orders, 2 files left out");
    expect(said(part, "ko").args.applied).toBe("feature/orders에 적용됨, 파일 2개 제외");
  });

  it.each([
    ["rejected", "rejected, nothing applied"],
    ["cancelled", "cancelled, nothing applied"],
    ["superseded", "rebuilt on the current folder, nothing of this Run applied"],
    ["running", "nothing applied yet"],
  ])("says what became of a %s Run", (state, text) => {
    expect(said({ state }).args.applied).toBe(text);
  });

  it("leaves the final period of the title out, which would end the line in the middle", () => {
    expect(said({ title: "Track the budget." }).args.title).toBe("Track the budget");
    expect(said({ title: "Wait for it..." }).args.title).toBe("Wait for it...");
  });

  it("does not call the agents' files a merged result before the merge", () => {
    const summary = said({ state: "running", merge: { commit: null } });
    expect(summary.code).toBe("changes.summary.runWorking");
    expect(summary.text).toContain("not merged yet, against main at b9e65df");
  });
});

describe("the files of a Run that are checked for Apply (section 13.1, B05-3)", () => {
  const notApplied = { code: "changes.revertable.notApplied", args: { number: 7 }, text: "" };
  const listed = (path: string, tree: string, revertable: unknown = notApplied) =>
    ({
      path,
      tree,
      status: "modified",
      added: 1,
      removed: 0,
      base: null,
      head: null,
      edits: [],
      verification: { then: "none", now: "none", text: { code: "x", args: {}, text: "" } },
      confidence: { level: "unattributed" },
      revertable,
    }) as unknown as ChangeFile;

  async function tab(first: { files: ChangeFile[]; run: CodeRun }) {
    ui.panels = [];
    const shown = { ...first };
    const memento = () => ({ get: () => undefined, update: async () => undefined, keys: () => [] });
    const lemon = {
      context: {
        extensionUri: vscode.Uri.file("/ext"),
        globalState: memento(),
        workspaceState: memento(),
      },
      log: { line: () => undefined },
      l10n: l10n("en"),
      service: {
        status: "connected",
        client: {
          call: async (method: string, params: { path?: string }) => {
            if (method === "changes.list")
              return { files: shown.files, groups: [], totals: { files: 1, added: 1, removed: 0 } };
            if (method === "changes.file") {
              const found = shown.files.find((f) => params.path?.endsWith(f.path))!;
              return { ...found, baseText: null, headText: null };
            }
            if (method === "coderun.show") return shown.run;
            throw new Error(`not answered: ${method}`);
          },
        },
        stateList: () => [],
        stateByWorkspace: () => undefined,
        onDidChange: () => ({ dispose() {} }),
        pollNow: () => undefined,
        latency: { rendered: () => undefined },
      },
    } as unknown as Lemon;
    const panels = new ChangesPanels(lemon);
    await panels.open({ workspace: "w1", scope: { run: "run-7" } });
    const panel = ui.panels[0]!;
    let count = 0;
    const send = async (message: object): Promise<ChangesState> => {
      await panel.send(message);
      return vi.waitFor(() => {
        const posted = panel.posted.filter(
          (m): m is { type: "state"; state: ChangesState } =>
            (m as { type?: string }).type === "state",
        );
        expect(posted.length).toBeGreaterThan(count);
        count = posted.length;
        return posted.at(-1)!.state;
      });
    };
    const changes = (more: object) =>
      send({ type: "changes", host: "local", workspace: "w1", scope: { run: "run-7" }, ...more });
    return { panels, shown, send, changes };
  }

  it("checks every file of the result, those without an edit too, and more than 500", async () => {
    const files = Array.from({ length: 640 }, (_, i) => listed(`src/f${i}.txt`, "../wt/merge"));
    const { panels, send, changes } = await tab({ files, run: run(false) });
    const state = await send({ type: "ready" });
    expect(state.checked).toHaveLength(640);
    const kept = state.checked.filter((key) => key !== "../wt/merge/src/f3.txt");
    expect((await changes({ checked: kept })).checked).toEqual(kept);
    panels.dispose();
  });

  it("keeps a file that came later, and one a filter hid, in; one the person took out stays out", async () => {
    const [a, b, c] = ["a", "b", "c"].map((name) => listed(`${name}.txt`, "../wt/a"));
    const { panels, shown, send, changes } = await tab({ files: [a!, b!], run: run(false) });
    await send({ type: "ready" });
    await changes({ checked: ["../wt/a/a.txt"] });
    // The agent wrote c.txt, and the merge moved the files into its own worktree.
    shown.files = [a!, b!, c!].map((f) => ({ ...f, tree: "../wt/merge" }));
    expect((await changes({})).checked).toEqual(["../wt/merge/a.txt", "../wt/merge/c.txt"]);
    shown.files = [{ ...a!, tree: "../wt/merge" }];
    await changes({ who: "codex" });
    await changes({ who: "codex", file: "../wt/merge/a.txt", checked: ["../wt/merge/a.txt"] });
    shown.files = [a!, b!, c!].map((f) => ({ ...f, tree: "../wt/merge" }));
    expect((await changes({ who: "everyone" })).checked).toEqual([
      "../wt/merge/a.txt",
      "../wt/merge/c.txt",
    ]);
    panels.dispose();
  });

  it("starts over with every file checked for Revert once the Run is applied", async () => {
    const { panels, shown, send, changes } = await tab({
      files: [listed("a.txt", "../wt/merge"), listed("b.txt", "../wt/merge")],
      run: run(false),
    });
    await send({ type: "ready" });
    await changes({ checked: ["../wt/merge/a.txt"] });
    shown.files = [listed("a.txt", "", true)];
    shown.run = { ...run(true), applied: { files: ["a.txt"], rest: ["b.txt"] } } as never;
    expect((await changes({})).checked).toEqual(["a.txt"]);
    panels.dispose();
  });
});

describe("scopeTabTitle", () => {
  const lemonOf = (language: Language, number?: number) =>
    ({
      l10n: l10n(language),
      service: {
        stateByWorkspace: () => ({
          episodes: new Map(number === undefined ? [] : [[14, { number }]]),
        }),
      },
    }) as unknown as Lemon;

  it.each([
    {
      language: "en" as const,
      titles: ["Changes · Episode #14", "Changes · Run #7", "Changes · Session", "Changes"],
    },
    {
      language: "ko" as const,
      titles: [
        "변경 사항 · 에피소드 #14",
        "변경 사항 · 격리 실행 #7",
        "변경 사항 · 세션",
        "변경 사항",
      ],
    },
  ])(
    "names the scope of the tab in $language, so two tabs are told apart",
    ({ language, titles }) => {
      const lemon = lemonOf(language, 14);
      const at = (scope: Parameters<typeof scopeTabTitle>[3], number?: number) =>
        scopeTabTitle(lemon, "local", "w1", scope, number);
      expect(at({ episode: 14 })).toBe(titles[0]);
      expect(at({ run: "7" })).toBe(titles[1]);
      expect(at({ session: 3 })).toBe(titles[2]);
      expect(at({ paths: ["a.ts"] })).toBe(titles[3]);
      // The tab of an episode and the tab of a Run are never the same title.
      expect(new Set([at({ episode: 14 }), at({ run: "7" })]).size).toBe(2);
    },
  );

  it("takes the number the host listed, else the service's, else the ID", () => {
    expect(scopeTabTitle(lemonOf("en"), "local", "w1", { episode: 14 }, 9)).toBe(
      "Changes · Episode #9",
    );
    expect(scopeTabTitle(lemonOf("en", 5), "local", "w1", { episode: 14 })).toBe(
      "Changes · Episode #5",
    );
    expect(scopeTabTitle(lemonOf("en"), "local", "w1", { episode: 14 })).toBe(
      "Changes · Episode #14",
    );
    expect(scopeTabTitle(lemonOf("en"), "local", "w1", { run: "22" }, 1)).toBe("Changes · Run #1");
  });
});

describe("the step of each edit in the Changes rows, from the steps of the edit's session (section 9.1)", () => {
  const item = (text: string, status: PlanItem["status"]): PlanItem => ({
    text,
    status,
    source: "todo",
  });
  const step = (id: number, episode: number, at: number, change: Partial<Step>): Step => ({
    id,
    session: 5,
    episode,
    at,
    kind: "progress",
    text: "",
    textCode: null,
    provenance: "claim",
    source: "todo",
    kindBy: "agent",
    status: null,
    items: [],
    events: [],
    supersedes: null,
    seq: id,
    ...change,
  });
  // Episode 21 states the plan, episode 22 has none of its own but marks a1 done and a2 started,
  // episode 23 states a newer plan.
  const T = NOW - 3_600_000;
  const steps: Step[] = [
    step(1, 21, T, { kind: "plan", items: [item("a1", "in_progress"), item("a2", "pending")] }),
    step(2, 22, T + 2000, { status: "completed", items: [item("a1", "completed")] }),
    step(3, 22, T + 2000, { status: "in_progress", items: [item("a2", "in_progress")] }),
    step(4, 23, T + 5000, { kind: "plan", items: [item("b1", "in_progress")], supersedes: 1 }),
  ];
  const edit = (event: number, episode: number, at: number): ChangeEdit => ({
    event,
    at,
    actor: "claude-code",
    tool: "claude-code",
    session: 5,
    episode,
    number: episode - 20,
    step: null,
    instruction: "Synthetic prompt",
    via: null,
    confidence: null,
    added: 1,
    removed: 0,
    version: event,
    revertable: true,
  });
  const changed = (path: string, edits: ChangeEdit[]) =>
    ({
      path,
      tree: "",
      status: "modified",
      added: 1,
      removed: 0,
      base: 1,
      head: 2,
      edits,
      verification: {
        then: "none",
        now: "none",
        text: { code: "changes.check.none", args: {}, text: "Not checked" },
      },
      confidence: { level: "exact" },
      revertable: true,
    }) as unknown as ChangeFile;
  const files = [
    changed("src/a.ts", [edit(301, 22, T + 1000)]),
    changed("src/b.ts", [edit(302, 22, T + 3000)]),
    changed("src/c.ts", [edit(311, 23, T + 6000)]),
  ];

  function hostLemon(journalCalls: string[]): Lemon {
    const memento = () => ({ get: () => undefined, update: async () => undefined, keys: () => [] });
    return {
      context: {
        extensionUri: vscode.Uri.file("/ext"),
        globalState: memento(),
        workspaceState: memento(),
      },
      log: { line: () => undefined },
      l10n: l10n("en"),
      service: {
        status: "connected",
        client: {
          call: async (method: string, params: { path?: string }) => {
            if (method === "changes.list") {
              return { files, groups: [], totals: { files: 3, added: 3, removed: 0 } };
            }
            if (method === "changes.file") {
              const found = files.find((f) => f.path === params.path)!;
              return { ...found, baseText: null, headText: null };
            }
            throw new Error(`not answered: ${method}`);
          },
        },
        journal: {
          call: async (method: string, params: { id: number }) => {
            journalCalls.push(method);
            if (method === "journal.episode") {
              return {
                episode: episode({ id: params.id, number: params.id - 20, session: 5 }),
                session: session({ id: 5, episodes: [21, 22, 23] }),
                events: [],
                decisions: [],
                steps: steps.filter((s) => s.episode === params.id),
              };
            }
            if (method === "journal.session") {
              return {
                session: session({ id: 5, episodes: [21, 22, 23] }),
                episodes: [],
                events: [],
                decisions: [],
                steps,
                approvals: [],
                questions: [],
              };
            }
            throw new Error(`not answered: ${method}`);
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

  it("names the top folder of the repository in a window on a folder inside it (section 12.5)", async () => {
    const summaryIn = async (inside: string, tree = "") => {
      ui.panels = [];
      const lemon = hostLemon([]);
      const top = tree ? "/work/shop-api-wt" : "/work/shop-api";
      const state = {
        folder: { name: inside ? "app" : "The shop", path: inside ? `${top}/${inside}` : top },
        workspace: { id: "w1", root: "/work/shop-api", name: "shop-api", seq: 1 },
        checkout: { top, tree, inside },
        sessions: new Map(),
        episodes: new Map(),
      };
      Object.assign(lemon.service, { stateByWorkspace: () => state });
      const panels = new ChangesPanels(lemon);
      const summaries = [];
      for (const [at, scope] of [{ episode: 21 }, { paths: ["src"] }].entries()) {
        await panels.open({ workspace: "w1", scope });
        const panel = ui.panels[at]!;
        await panel.send({ type: "ready" });
        const shown = await vi.waitFor(() => {
          const posted = panel.posted.filter(
            (m): m is { type: "state"; state: ChangesState } =>
              (m as { type?: string }).type === "state",
          );
          expect(posted.length).toBeGreaterThan(0);
          return posted.at(-1)!.state.summary;
        });
        expect(shown.text.endsWith(` in ${shown.args.workspace}`), shown.text).toBe(true);
        summaries.push(shown.args.workspace);
      }
      panels.dispose();
      return summaries;
    };
    expect(await summaryIn("app")).toEqual(["shop-api", "shop-api"]);
    expect(await summaryIn("packages/app")).toEqual(["shop-api", "shop-api"]);
    expect(await summaryIn("app", "../shop-api-wt")).toEqual(["shop-api-wt", "shop-api-wt"]);
    // On the repository itself the window's own name for the folder stays.
    expect(await summaryIn("")).toEqual(["The shop", "The shop"]);
  });

  it("asks for the detail with the filter of the list, and an older host without it (RV25)", async () => {
    const detailOf = async (who: string, refuse?: HostError) => {
      ui.panels = [];
      const lemon = hostLemon([]);
      const client = lemon.service.client!;
      const call = client.call.bind(client);
      // What was asked for the newest list: a tab can load more than once.
      const asked: Record<string, unknown>[] = [];
      Object.assign(client, {
        call: async (method: string, params: Record<string, unknown>) => {
          if (method === "changes.list") asked.length = 0;
          if (method !== "changes.file") return call(method, params);
          asked.push(params);
          if ("who" in params && refuse) throw refuse;
          return { ...files[0], baseText: "one\n", headText: "two\n" };
        },
      });
      const panels = new ChangesPanels(lemon);
      await panels.open({ workspace: "w1", scope: { since: 1 } });
      const panel = ui.panels[0]!;
      await panel.send({ type: "ready" });
      const scope = { since: 1 };
      const pick = { type: "changes", host: "local", workspace: "w1", scope, who, checks: "any" };
      await panel.send(pick);
      const shown = await vi.waitFor(() => {
        const last = panel.posted.at(-1) as { type?: string; state: ChangesState };
        expect(last.type === "state" && last.state.who === who).toBe(true);
        return last.state.selected;
      });
      panels.dispose();
      return { asked: asked.map((params) => params.who), text: shown?.headText };
    };
    expect(await detailOf("everyone")).toEqual({ asked: [undefined], text: "two\n" });
    expect(await detailOf("codex")).toEqual({ asked: ["codex"], text: "two\n" });
    const unknown = new HostError("invalid", "unknown field `who`", true);
    expect(await detailOf("codex", unknown)).toEqual({
      asked: ["codex", undefined],
      text: "two\n",
    });
    // What a host refuses with a reason is not asked again without the filter.
    const left = new HostError("not_found", "Not in it", true, "changes.refused.notInScope");
    expect(await detailOf("codex", left)).toEqual({ asked: ["codex"], text: null });
  });

  /** The agent and the title in the summary of a session of the given title. */
  const summaryOf = async (
    language: Language,
    title: string,
    scope: { session: number } | { episode: number },
    over?: Partial<Session>,
  ) => {
    ui.panels = [];
    const lemon = hostLemon([]);
    // A session given here says no instruction with its edits either.
    const asked = over ? null : "Synthetic prompt";
    const listed = files.map((file) => ({
      ...file,
      edits: file.edits.map((e) => ({ ...e, instruction: asked })),
    }));
    const { call } = lemon.service.client!;
    Object.assign(lemon.service.client!, {
      call: async (method: string, params: { path?: string }) =>
        method === "changes.list"
          ? { files: listed, groups: [], totals: { files: 3, added: 3, removed: 0 } }
          : call.call(lemon.service.client, method, params),
    });
    const mine = session({
      id: 5,
      actor: "person",
      tool: "person",
      title,
      episodes: [21],
      ...over,
    });
    const state = {
      folder: { name: "shop", path: "/work/shop" },
      sessions: new Map([[5, mine]]),
      episodes: new Map(),
    };
    Object.assign(lemon.service, { stateByWorkspace: () => state });
    Object.assign(lemon, { l10n: l10n(language) });
    const panels = new ChangesPanels(lemon);
    await panels.open({ workspace: "w1", scope });
    const panel = ui.panels[0]!;
    await panel.send({ type: "ready" });
    const { args } = await vi.waitFor(() => {
      const posted = panel.posted.filter(
        (m): m is { type: "state"; state: ChangesState } =>
          (m as { type?: string }).type === "state",
      );
      expect(posted.length).toBeGreaterThan(0);
      return posted.at(-1)!.state.summary;
    });
    panels.dispose();
    return [args.tool, args.title];
  };

  it("says who edited and the host's own titles in the person's language", async () => {
    const scope = { session: 5 };
    expect(await summaryOf("en", "Your edits", scope)).toEqual(["You", "Your edits"]);
    expect(await summaryOf("ko", "Your edits", scope)).toEqual(["직접", "직접 수정"]);
    expect(await summaryOf("ko", "Revert session: Fix **it**.", scope)).toEqual([
      "직접",
      "세션 되돌리기: Fix it",
    ]);
    // A tool that sends its events is named by its own label (section 3.1).
    const bot = { actor: "other", tool: "budget-bot" } as const;
    for (const language of ["en", "ko"] as const) {
      expect((await summaryOf(language, "Nightly", scope, bot))[0]).toBe("budget-bot");
      expect((await summaryOf(language, "Nightly", { episode: 21 }, bot))[0]).toBe("budget-bot");
    }
  });

  it("names a session without a title by its agent and its newest episode, never by its ID", async () => {
    const scope = { session: 5 };
    const codex = { actor: "codex", tool: "codex" } as const;
    expect(await summaryOf("en", "", scope, { ...codex, number: 14 })).toEqual([
      "Codex",
      "Codex #14",
    ]);
    expect(await summaryOf("ko", "", scope, { ...codex, number: null })).toEqual([
      "Codex",
      "Codex",
    ]);
    // An older host sends no number.
    const older = { ...codex, number: undefined };
    expect(await summaryOf("en", "", scope, older)).toEqual(["Codex", "Codex"]);
  });

  it("names the plan an earlier episode stated for the edits of a later episode from when it went on with it", async () => {
    ui.panels = [];
    const journalCalls: string[] = [];
    const panels = new ChangesPanels(hostLemon(journalCalls));
    await panels.open({ workspace: "w1", scope: { session: 5 } });
    const panel = ui.panels[0]!;
    await panel.send({ type: "ready" });
    const state = await vi.waitFor(() => {
      const posted = panel.posted.filter(
        (m): m is { type: "state"; state: ChangesState } =>
          (m as { type?: string }).type === "state",
      );
      expect(posted.length).toBeGreaterThan(0);
      return posted.at(-1)!.state;
    });
    // 301 was made before episode 22 touched the plan of episode 21.
    expect(state.editSteps).toEqual({
      302: { number: 2, text: "a2", kind: null },
      311: { number: 1, text: "b1", kind: null },
    });
    // The session's steps are asked once for both of its episodes.
    expect(journalCalls.filter((m) => m === "journal.session")).toHaveLength(1);
    panels.dispose();
  });
});

describe("the checks that failed after a file's last change (N3-P2-27, section 13.1)", () => {
  const edit = (seq: number, path: string, via?: number): JournalEvent =>
    event({
      seq,
      session: 5,
      kind: "edit",
      files: [path],
      detail: {
        kind: "edit",
        path,
        added: 1,
        removed: 0,
        version: seq,
        ...(via !== undefined ? { via } : {}),
      },
    });
  const command = (
    seq: number,
    text: string,
    change: { failed?: boolean; check?: boolean; exitCode?: number | null; output?: string } = {},
  ): JournalEvent =>
    event({
      seq,
      session: 5,
      kind: "command",
      detail: {
        kind: "command",
        command: text,
        exitCode: change.exitCode === undefined ? (change.failed ? 1 : 0) : change.exitCode,
        failed: change.failed ?? false,
        check: change.check ?? true,
        output: change.output ?? "",
        durationMs: 100,
        declined: false,
      },
    });

  it("keeps the last lines of the output, and cuts a long tail from its start", () => {
    const lines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
    expect(outputTail(`${lines.join("\r\n")}\r\n`)).toBe(
      lines.slice(-CHECK_OUTPUT_LINES).join("\n"),
    );
    const long = outputTail("x".repeat(5000));
    expect(long.startsWith("…")).toBe(true);
    expect(long.length).toBe(1201);
  });

  it("names each check by its newest run after the newest edit, and only the failed ones", () => {
    const events = [
      command(9, "npm test", { failed: true, output: "before the edit" }),
      edit(10, "src/report/monthly.ts"),
      command(11, "npm test", { failed: true, exitCode: 1, output: "first" }),
      command(12, "npm run lint", { failed: true, exitCode: 2, output: "lint" }),
      command(13, "npm run lint"),
      command(14, " npm test ", { failed: true, exitCode: 3, output: "1 failing" }),
      command(15, "git push", { failed: true, check: false }),
    ];
    expect(failedChecksOf(events)).toEqual([
      { command: "npm test", exitCode: 3, output: "1 failing" },
    ]);
  });

  it("leaves out a failure the host's list no longer holds, as a later pass covers it (section 3.1)", () => {
    const events = [
      edit(10, "src/report/monthly.ts"),
      command(11, "npm test -- monthly", { failed: true, output: "1 failing" }),
      command(12, "npm run lint", { failed: true, exitCode: 2, output: "lint" }),
      command(13, "npm test"),
    ];
    const check = (event: number, text: string, failed: boolean) => ({
      command: text,
      exitCode: failed ? 1 : 0,
      failed,
      at: event,
      event,
    });
    const judged = [check(12, "npm run lint", true), check(13, "npm test", false)];
    expect(failedChecksOf(events, judged)).toEqual([
      { command: "npm run lint", exitCode: 2, output: "lint" },
    ]);
  });

  it("a run whose result nobody told takes no failure away and adds none", () => {
    const events = [
      edit(10, "src/report/monthly.ts"),
      command(11, "npm test", { failed: true, exitCode: 1, output: "1 failing" }),
      command(12, "npm test", { exitCode: null }),
      command(13, "npm run lint", { exitCode: null, output: "2 problems" }),
      command(14, "npm run types", { exitCode: null, failed: true, output: "failed, no code" }),
    ];
    expect(failedChecksOf(events)).toEqual([
      { command: "npm test", exitCode: 1, output: "1 failing" },
      { command: "npm run types", exitCode: null, output: "failed, no code" },
    ]);
  });

  it("counts a change the command scan stored at the command that made it", () => {
    const events = [
      command(20, "npm test", { failed: true, output: "ran before the generator" }),
      command(21, "node scripts/generate.mjs", { check: false }),
      edit(22, "src/generated.ts", 21),
    ];
    // The test at 20 ran before the change was made (at 21): nothing failed after it.
    expect(failedChecksOf(events)).toEqual([]);
    const later = [...events, command(23, "npm test", { failed: true, output: "after" })];
    expect(failedChecksOf(later)).toEqual([{ command: "npm test", exitCode: 1, output: "after" }]);
  });

  function checkLemon(journalCalls: unknown[]): Lemon {
    const memento = () => ({ get: () => undefined, update: async () => undefined, keys: () => [] });
    const failing = {
      path: "src/report/monthly.ts",
      tree: "",
      status: "modified",
      added: 1,
      removed: 0,
      base: 1,
      head: 2,
      edits: [{ event: 10, session: 5, episode: 21, number: 1, at: NOW, step: null }],
      verification: {
        then: "failed",
        now: "failed",
        text: { code: "changes.check.failed", args: { count: 1 }, text: "1 check failed" },
      },
      confidence: { level: "exact" },
      revertable: true,
    };
    const passing = {
      ...failing,
      path: "src/report/other.ts",
      verification: {
        then: "passed",
        now: "passed",
        text: { code: "changes.check.passed", args: {}, text: "Passed" },
      },
    };
    const journal = async (method: string, params: unknown) => {
      journalCalls.push([method, params]);
      if (method === "journal.session") {
        return {
          session: session({ id: 5, episodes: [21] }),
          episodes: [],
          events: [
            edit(10, "src/report/monthly.ts"),
            command(11, "npm test", { failed: true, output: "1 failing" }),
          ],
          decisions: [],
          steps: [],
          approvals: [],
          questions: [],
        };
      }
      if (method === "journal.episode") {
        return {
          episode: episode({ id: 21, number: 1, session: 5 }),
          session: session({ id: 5, episodes: [21] }),
          events: [],
          decisions: [],
          steps: [],
        };
      }
      throw new Error(`not answered: ${method}`);
    };
    return {
      context: {
        extensionUri: vscode.Uri.file("/ext"),
        globalState: memento(),
        workspaceState: memento(),
      },
      log: { line: () => undefined },
      l10n: l10n("en"),
      service: {
        status: "connected",
        // The service's Journal calls the same host connection (../journal.ts).
        client: {
          call: async (method: string, params: { path?: string }) => {
            if (method === "changes.list") {
              return { files: [failing, passing], groups: [], totals: {} };
            }
            if (method === "changes.file") {
              const found = [failing, passing].find((f) => f.path === params.path)!;
              return { ...found, baseText: null, headText: null };
            }
            return journal(method, params);
          },
        },
        journal: { call: journal },
        stateList: () => [],
        stateByWorkspace: () => undefined,
        onDidChange: () => ({ dispose() {} }),
        pollNow: () => undefined,
        latency: { rendered: () => undefined },
      },
    } as unknown as Lemon;
  }

  it("sends them by file in the state, for the files whose check failed now", async () => {
    ui.panels = [];
    const journalCalls: unknown[] = [];
    const panels = new ChangesPanels(checkLemon(journalCalls));
    await panels.open({ workspace: "w1", scope: { session: 5 } });
    const panel = ui.panels[0]!;
    await panel.send({ type: "ready" });
    const state = await vi.waitFor(() => {
      const posted = panel.posted.filter(
        (m): m is { type: "state"; state: ChangesState } =>
          (m as { type?: string }).type === "state",
      );
      expect(posted.length).toBeGreaterThan(0);
      return posted.at(-1)!.state;
    });
    expect(state.failedChecks).toEqual({
      "src/report/monthly.ts": [{ command: "npm test", exitCode: 1, output: "1 failing" }],
    });
    expect(journalCalls).toContainEqual([
      "journal.session",
      { workspace: "w1", id: 5, limit: 500 },
    ]);
    panels.dispose();
  });

  it("a tab closed while it loads stops there, with no error of its closed panel", async () => {
    for (const waitsFor of ["changes.file", "journal.session"]) {
      ui.panels = [];
      const lines: string[] = [];
      let release = () => {};
      const answer = new Promise<void>((resolve) => (release = resolve));
      let asked = false;
      const lemon = checkLemon([]);
      lemon.log.line = (line: string) => void lines.push(line);
      type Calls = { call: (method: string, params: object) => Promise<unknown> };
      for (const calls of [lemon.service.client, lemon.service.journal] as unknown as Calls[]) {
        const call = calls.call;
        calls.call = async (method, params) => {
          if (method === waitsFor) {
            asked = true;
            await answer;
          }
          return call(method, params);
        };
      }
      const panels = new ChangesPanels(lemon);
      void panels.open({ workspace: "w1", scope: { session: 5 } });
      const panel = await vi.waitFor(() => {
        expect(ui.panels).toHaveLength(1);
        return ui.panels[0]!;
      });
      void panel.send({ type: "ready" });
      await vi.waitFor(() => expect(asked, waitsFor).toBe(true));
      panel.close();
      release();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(lines, waitsFor).toEqual([]);
      expect(panel.posted.filter((m) => (m as { type?: string }).type === "state")).toEqual([]);
      panels.dispose();
    }
  });

  it("Open session of an empty session scope opens the session window on it", async () => {
    ui.panels = [];
    ui.executed = [];
    const panels = new ChangesPanels(checkLemon([]));
    await panels.open({ workspace: "w1", scope: { session: 5 } });
    const panel = ui.panels[0]!;
    await panel.send({ type: "select", host: "local", session: 5 });
    expect(ui.executed).toContainEqual([
      "lemon.openSessionWindow",
      { selection: { host: "local", session: 5 } },
    ]);
    const before = ui.executed.length;
    await panel.send({ type: "select", host: "local", session: null });
    expect(ui.executed).toHaveLength(before);
    panels.dispose();
  });

  it.each([
    [
      new HostError("not_found", "The selected version was removed.", true),
      "The selected version was removed.",
    ],
    [new HostError("internal", "Timed out"), "The host did not answer this request."],
  ])("N4-P2-20: names the host's reason or the missing answer", async (error, expected) => {
    ui.panels = [];
    const lemon = checkLemon([]);
    vi.spyOn(lemon.service.client!, "call").mockRejectedValue(error);
    const panels = new ChangesPanels(lemon);
    await panels.open({ workspace: "w1", scope: { session: 5 } });
    const panel = ui.panels[0]!;
    await panel.send({ type: "ready" });
    await vi.waitFor(() =>
      expect(panel.posted).toContainEqual(
        expect.objectContaining({
          type: "unavailable",
          reason: expect.objectContaining({ text: expected }),
        }),
      ),
    );
    panels.dispose();
  });
});
