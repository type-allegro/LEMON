// The CodeLens provider of the editor (docs/extension.md sections 6.9 and 6.13): the lenses follow
// the chosen language when it changes, and the provider records what it served, which the VS Code
// suite waits for instead of a fixed time.
import { describe, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  lens: undefined as
    | undefined
    | {
        onDidChangeCodeLenses: (listener: () => void) => { dispose(): void };
        provideCodeLenses: (doc: unknown) => Promise<unknown[]>;
      },
  enabled: true,
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const none = { dispose() {} };
  return {
    ...actual,
    commands: { registerCommand: () => none },
    languages: {
      registerCodeLensProvider: (_selector: unknown, provider: typeof hooks.lens) => {
        hooks.lens = provider;
        return none;
      },
      registerHoverProvider: () => none,
    },
    window: {
      ...actual.window,
      createTextEditorDecorationType: () => ({ dispose() {} }),
      onDidChangeVisibleTextEditors: () => none,
      visibleTextEditors: [],
    },
    workspace: {
      onDidChangeConfiguration: () => none,
      getConfiguration: () => ({ get: () => hooks.enabled }),
    },
  };
});

import * as vscode from "vscode";
import { NOW, episode, session } from "../test/fixtures";
import type { BlameEntry } from "./blame";
import { registerCodeLens, setEditingNow } from "./codelens";
import { EditorFeatures, lensServed } from "./editor";
import type { Lemon } from "./extension";
import { L10n } from "./l10n";
import { DecisionsProvider } from "./tree";
import type { LemonService } from "./service";
import { EpisodeDetails } from "./window/episodeDetails";
import treeEnglish from "../l10n/src/tree.en.json";
import treeKorean from "../l10n/src/tree.ko.json";
import english from "../l10n/src/editor.en.json";
import korean from "../l10n/src/editor.ko.json";

function l10nWith(setting: () => string): L10n {
  return new L10n({
    displayLanguage: () => "en",
    setting,
    bundle: (language) => (language === "ko" ? korean : english),
    catalog: () => ({}),
    loaded: () => undefined,
  });
}

function features(entry: BlameEntry | undefined, steps: unknown[] = []) {
  const service = {
    onDidChange: () => ({ dispose() {} }),
    stateByWorkspace: () => ({ episodes: new Map([[1, episode({ id: 1, number: 1 })]]) }),
  };
  const blame = {
    onDidChange: () => ({ dispose() {} }),
    ensure: async () => entry,
    target: () => ({ workspace: "w1", tree: "", path: "a.ts" }),
    get: () => entry,
  };
  const details = {
    via: async () => undefined,
    ofEvent: async () => ({ steps }),
    sessionSteps: async () => steps,
  };
  return new EditorFeatures(service as never, blame as never, details as never);
}

const range = {
  start: 1,
  end: 1,
  event: 4,
  session: 1,
  episode: 1,
  actor: "claude-code" as const,
  at: NOW - 60_000,
  exact: true,
  confidence: null,
  unattributed: false,
};

const doc = (version: number) =>
  ({ uri: vscode.Uri.file("/w/a.ts"), version, lineCount: 3, isClosed: false }) as never;

describe("the CodeLens provider", () => {
  it("keeps lenses at least four source lines apart even for different writers", async () => {
    const l10n = l10nWith(() => "en");
    const subscriptions = registerCodeLens({ l10n } as unknown as Lemon);
    const editor = features({
      ranges: [
        range,
        { ...range, start: 2, end: 2, actor: "person", session: 2, episode: 2 },
        { ...range, start: 3, end: 3, actor: "codex", session: 3, episode: 3 },
      ],
      known: true,
      version: 3,
    });
    const lenses = (await hooks.lens?.provideCodeLenses(doc(3))) as vscode.CodeLens[];
    expect(new Set(lenses.map((lens) => lens.range.start.line))).toEqual(new Set([0]));
    expect(lenses.map((lens) => lens.command?.title).slice(0, 3)).toEqual([
      "Why?",
      "Diff",
      "Revert this edit",
    ]);
    editor.dispose();
    for (const s of subscriptions) s.dispose();
  });
  it("asks VS Code for the lenses again when the language changes, and speaks the new one", async () => {
    let setting = "en";
    const l10n = l10nWith(() => setting);
    const subscriptions = registerCodeLens({ l10n } as unknown as Lemon);
    const editor = features({ ranges: [range], known: true, version: 3 });
    let asked = 0;
    hooks.lens?.onDidChangeCodeLenses(() => (asked += 1));
    const titles = async () =>
      ((await hooks.lens?.provideCodeLenses(doc(3))) as vscode.CodeLens[]).map(
        (l) => l.command?.title,
      );
    const english = await titles();
    expect(english.at(-1)).toMatch(/^● Claude Code · #1 · .* ago/);
    expect(english.slice(0, 3)).toEqual(["Why?", "Diff", "Revert this edit"]);
    setting = "ko";
    l10n.refresh();
    expect(asked).toBe(1);
    expect((await titles()).slice(0, 3)).toEqual(["왜?", "변경 보기", "이 수정 되돌리기"]);
    editor.dispose();
    for (const s of subscriptions) s.dispose();
    setting = "en";
    l10n.refresh();
    expect(asked).toBe(1);
  });

  it("says the step of the edit in the words of the episode's steps", async () => {
    const l10n = l10nWith(() => "en");
    const subscriptions = registerCodeLens({ l10n } as unknown as Lemon);
    const step = (id: number, at: number, text: string, events: number[]) => ({
      id,
      session: 1,
      episode: 1,
      at,
      kind: "progress",
      text,
      textCode: null,
      items: [],
      events,
      supersedes: null,
    });
    const editor = features({ ranges: [range], known: true, version: 3 }, [
      step(1, 1, "read the retry code", [2]),
      step(2, 2, "check the limit on add before it is written to the ledger file", [4]),
    ]);
    const lenses = (await hooks.lens?.provideCodeLenses(doc(3))) as vscode.CodeLens[];
    // The second step, its text cut to 40 characters.
    expect(lenses.at(-1)?.command?.title).toMatch(
      /^● Claude Code · #1 · .* ago · ✓ .* · step 2: check the limit on add before it is wri…$/,
    );
    editor.dispose();
    for (const s of subscriptions) s.dispose();
  });

  it("records the lenses it served, with the version of the text and of the blame", async () => {
    const l10n = l10nWith(() => "en");
    const subscriptions = registerCodeLens({ l10n } as unknown as Lemon);
    const editor = features({ ranges: [range], known: true, version: 2 });
    const before = lensServed.seq;
    await hooks.lens?.provideCodeLenses(doc(3));
    expect(lensServed.seq).toBe(before + 1);
    expect(lensServed.last).toMatchObject({ version: 3, blameVersion: 2, count: 4 });
    hooks.enabled = false;
    await hooks.lens?.provideCodeLenses(doc(3));
    expect(lensServed.seq).toBe(before + 1);
    hooks.enabled = true;
    editor.dispose();
    for (const s of subscriptions) s.dispose();
  });
});

describe("the step of a lens, from the steps of the edit's session (section 9.1)", () => {
  it.each([
    { went: "on with it", touched: true, end: " · step 2: test the limit" },
    { went: "nowhere near it", touched: false, end: "" },
  ])("names the plan of an earlier episode when the edit's episode went $went", async (is) => {
    const l10n = l10nWith(() => "en");
    const subscriptions = registerCodeLens({ l10n } as unknown as Lemon);
    const plan = {
      id: 1,
      session: 5,
      episode: 21,
      at: NOW - 600_000,
      kind: "plan",
      text: "Plan",
      textCode: null,
      provenance: "claim",
      source: "todo",
      kindBy: "agent",
      status: null,
      items: [
        { text: "check the limit on add", status: "in_progress", source: "todo" },
        { text: "test the limit", status: "pending", source: "todo" },
      ],
      events: [],
      supersedes: null,
      seq: 1,
    };
    const updates = plan.items.map(({ text, source }, i) => ({
      ...plan,
      id: 2 + i,
      episode: 22,
      at: plan.at + 1000,
      kind: "progress",
      items: [{ text, status: i === 0 ? "completed" : "in_progress", source }],
      seq: 2 + i,
    }));
    const later = episode({ id: 22, number: 2, session: 5 });
    const calls: string[] = [];
    const service = {
      onDidChange: () => ({ dispose() {} }),
      stateByWorkspace: () => ({ episodes: new Map([[22, later]]), sessions: new Map() }),
      journal: {
        call: async (method: string) => {
          calls.push(method);
          if (method === "journal.episode") {
            return {
              episode: later,
              session: session({ id: 5 }),
              events: [{ id: 4, episode: 22, detail: { kind: "edit" } }],
              decisions: [],
              steps: [],
            };
          }
          if (method === "journal.session") {
            const view = { session: session({ id: 5 }), episodes: [], events: [], decisions: [] };
            const steps = is.touched ? [plan, ...updates] : [plan];
            return { ...view, steps, approvals: [], questions: [] };
          }
          throw new Error(`not answered: ${method}`);
        },
      },
    };
    const entry = {
      ranges: [{ ...range, session: 5, episode: 22 }],
      known: true,
      version: 3,
    };
    const blame = {
      onDidChange: () => ({ dispose() {} }),
      ensure: async () => entry,
      target: () => ({ workspace: "w1", tree: "", path: "a.ts" }),
      get: () => entry,
    };
    const editor = new EditorFeatures(
      service as never,
      blame as never,
      new EpisodeDetails(service as never),
    );
    const lenses = (await hooks.lens?.provideCodeLenses(doc(3))) as vscode.CodeLens[];
    const title = lenses.at(-1)?.command?.title ?? "";
    expect(title).toMatch(/^● Claude Code · #2 · .* ago · ✓ /);
    expect(title.includes(" · step ")).toBe(is.touched);
    expect(title.endsWith(is.end)).toBe(true);
    expect(calls).toContain("journal.session");
    editor.dispose();
    for (const s of subscriptions) s.dispose();
  });
});

describe("the language the lenses were served in", () => {
  it("is on every serve: the chosen language at the moment the lenses were made", async () => {
    let setting = "en";
    const l10n = l10nWith(() => setting);
    const subscriptions = registerCodeLens({ l10n } as unknown as Lemon);
    const editor = features({ ranges: [range], known: true, version: 3 });
    await hooks.lens?.provideCodeLenses(doc(3));
    expect(lensServed.last).toMatchObject({ count: 4, language: "en" });
    setting = "ko";
    l10n.refresh();
    // A serve after the switch is in Korean; one that started before it and ends after it too,
    // because the text is made when the lenses are made, not when VS Code asked.
    await hooks.lens?.provideCodeLenses(doc(3));
    expect(lensServed.last).toMatchObject({ count: 4, language: "ko" });
    expect(lensServed.byUri.get(vscode.Uri.file("/w/a.ts").toString())?.language).toBe("ko");
    setting = "en";
    l10n.refresh();
    await hooks.lens?.provideCodeLenses(doc(3));
    expect(lensServed.last?.language).toBe("en");
    editor.dispose();
    for (const s of subscriptions) s.dispose();
  });

  it("is on a serve of no lenses too, and null where no localizer is registered", async () => {
    const l10n = l10nWith(() => "ko");
    const subscriptions = registerCodeLens({ l10n } as unknown as Lemon);
    const editor = features(undefined);
    await hooks.lens?.provideCodeLenses(doc(1));
    expect(lensServed.last).toMatchObject({ count: 0, language: "ko" });
    for (const s of subscriptions) s.dispose();
    await hooks.lens?.provideCodeLenses(doc(1));
    expect(lensServed.last).toMatchObject({ count: 0, language: null });
    editor.dispose();
  });
});

describe("the Decisions tree without an l10n of its own", () => {
  it("speaks the extension's language and rebuilds when it changes", async () => {
    let setting = "en";
    const l10n = new L10n({
      displayLanguage: () => "en",
      setting: () => setting,
      bundle: (language) =>
        language === "ko" ? { ...treeKorean, ...korean } : { ...treeEnglish, ...english },
      catalog: () => ({}),
      loaded: () => undefined,
    });
    const subscriptions = registerCodeLens({ l10n } as unknown as Lemon);
    const service = {
      onDidChange: () => ({ dispose() {} }),
      allDecisions: () => [
        {
          id: 1,
          key: "k",
          value: "v",
          status: "decided",
          actor: "person",
          created: NOW,
          episode: null,
          supersedes: null,
          rationale: "",
          paths: [],
        },
      ],
    } as unknown as LemonService;
    const provider = new DecisionsProvider(service, undefined, () => NOW);
    let fired = 0;
    provider.onDidChangeTreeData(() => (fired += 1));
    expect((provider.getChildren()[0] as vscode.TreeItem).label).toBe("Current");
    setting = "ko";
    l10n.refresh();
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(fired).toBe(1);
    expect((provider.getChildren()[0] as vscode.TreeItem).label).toBe("현재");
    provider.dispose();
    for (const s of subscriptions) s.dispose();
  });
});

describe("the one row of the lines an agent edits now (N5-P1-4, section 6.8)", () => {
  it("says Editing in the row of the recorded lens and adds no second Why?, Diff and Revert", async () => {
    let setting = "en";
    const l10n = l10nWith(() => setting);
    const subscriptions = registerCodeLens({ l10n } as unknown as Lemon);
    const editor = features({ ranges: [range], known: true, version: 3 });
    let asked = 0;
    hooks.lens?.onDidChangeCodeLenses(() => (asked += 1));
    const rows = async () =>
      ((await hooks.lens?.provideCodeLenses(doc(3))) as vscode.CodeLens[]).map(
        (lens) => lens.command?.title,
      );
    const uri = vscode.Uri.file("/w/a.ts").toString();
    expect(await rows()).toHaveLength(4);
    setEditingNow(uri, { event: 4, path: "src/a.ts" });
    expect(asked).toBe(1);
    const english = await rows();
    // One set: the actions, then the sentence, which says what is edited now.
    expect(english).toHaveLength(4);
    expect(english.filter((title) => title === "Why?")).toHaveLength(1);
    expect(english.slice(0, 3)).toEqual(["Why?", "Diff", "Revert this edit"]);
    expect(english[3]).toMatch(/^● Claude Code · #1 · .* ago · .*Editing src\/a\.ts$/);
    // The Korean of the same row comes from the same keys.
    setting = "ko";
    l10n.refresh();
    const korean = await rows();
    expect(korean).toHaveLength(4);
    expect(korean.slice(0, 3)).toEqual(["왜?", "변경 보기", "이 수정 되돌리기"]);
    expect(korean[3]).toMatch(/src\/a\.ts 수정 중$/);
    // Another edit is the one edited now: this row says nothing of it. Its end clears the words.
    setEditingNow(uri, { event: 9, path: "src/b.ts" });
    expect((await rows())[3]).not.toMatch(/수정 중/);
    setEditingNow(uri, { event: 4, path: "src/a.ts" });
    // Its session does not run any more: the row stays without the words, and the editor is asked.
    const before = asked;
    setEditingNow(uri, { event: 4, path: null });
    expect(asked).toBe(before + 1);
    expect(await rows()).toHaveLength(4);
    expect((await rows())[3]).not.toMatch(/수정 중/);
    setEditingNow(uri, { event: 4, path: "src/a.ts" });
    setEditingNow(uri, undefined);
    expect((await rows())[3]).not.toMatch(/수정 중/);
    expect(asked).toBeGreaterThanOrEqual(4);
    editor.dispose();
    for (const s of subscriptions) s.dispose();
    setting = "en";
    l10n.refresh();
  });

  it("keeps the row of the edited lines when a neighbour row is within four lines", async () => {
    const l10n = l10nWith(() => "en");
    const subscriptions = registerCodeLens({ l10n } as unknown as Lemon);
    const editor = features({
      ranges: [
        range,
        { ...range, start: 3, end: 3, actor: "codex", session: 3, episode: 3, event: 7 },
      ],
      known: true,
      version: 3,
    });
    const uri = vscode.Uri.file("/w/a.ts").toString();
    const rows = async () =>
      ((await hooks.lens?.provideCodeLenses(doc(3))) as vscode.CodeLens[]).map(
        (lens) => lens.command?.title,
      );
    expect((await rows()).at(-1)).toMatch(/^● Claude Code/);
    setEditingNow(uri, { event: 7, path: "src/a.ts" });
    const edited = await rows();
    expect(edited).toHaveLength(4);
    expect(edited.at(-1)).toMatch(/^● Codex .*Editing src\/a\.ts$/);
    setEditingNow(uri, undefined);
    editor.dispose();
    for (const s of subscriptions) s.dispose();
  });
});
