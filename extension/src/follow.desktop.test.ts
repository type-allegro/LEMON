// Follow on a desktop session (docs/extension.md section 6.8, FW8): the real FileFollower, the real
// lemon-version documents and the real lenses, fed with events as the session window holds them and
// with a desktop that answers, does not answer, and answers again.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ui = vi.hoisted(() => ({
  shown: [] as { uri: string; text: string; options: Record<string, unknown> }[],
  marked: [] as { uri: string; lines: [number, number][] }[],
  /** What is drawn now: the options of each decoration type and its lines. */
  drawn: new Map<Record<string, unknown>, [number, number][]>(),
  commands: [] as unknown[][],
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  lenses: [] as { scheme: string; provide: (doc: unknown) => unknown }[],
  typed: undefined as undefined | ((event: unknown) => void),
  tabs: [] as { input: { uri: unknown } }[],
  /** The groups from left to right and the active one, for a test about where a file opens. */
  layout: null as null | { groups: { input: unknown }[][]; active: number },
  /** The provider of the lemon-version documents, as VS Code asks it. */
  content: undefined as undefined | { provideTextDocumentContent(uri: unknown): Promise<string> },
}));

vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  realpath: async (path: string) => path,
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const none = { dispose() {} };
  const register = (selector: { scheme: string } | { scheme: string }[], provider: unknown) => {
    for (const { scheme } of [selector].flat())
      ui.lenses.push({
        scheme,
        provide: (doc) =>
          (provider as { provideCodeLenses(doc: unknown): unknown }).provideCodeLenses(doc),
      });
    return none;
  };
  return {
    ...actual,
    TextEditorSelectionChangeKind: { Keyboard: 1, Mouse: 2 },
    TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
    commands: {
      registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
        ui.handlers.set(id, handler);
        return none;
      },
      executeCommand: async (...args: unknown[]) => {
        ui.commands.push(args);
      },
    },
    languages: { registerCodeLensProvider: register, registerHoverProvider: () => none },
    window: {
      ...actual.window,
      visibleTextEditors: [],
      onDidChangeVisibleTextEditors: () => none,
      onDidChangeActiveTextEditor: () => none,
      onDidChangeTextEditorSelection: (listener: (event: unknown) => void) => {
        ui.typed = listener;
        return none;
      },
      createTextEditorDecorationType: (options: Record<string, unknown>) => ({
        options,
        dispose: () => ui.drawn.delete(options),
      }),
      get tabGroups() {
        if (ui.layout) {
          const all = ui.layout.groups.map((tabs, at) => ({
            viewColumn: at + 1,
            tabs,
            activeTab: tabs[0],
          }));
          return { all, activeTabGroup: all[ui.layout.active - 1] };
        }
        const group = { viewColumn: 1, tabs: ui.tabs, activeTab: undefined };
        return { all: [group], activeTabGroup: group };
      },
      showTextDocument: async (
        { uri, getText }: vscode.TextDocument,
        options: Record<string, unknown>,
      ) => {
        const text = getText();
        ui.shown.push({ uri: uri.toString(), text, options });
        ui.tabs = [{ input: { uri } }];
        // The preview tab of the group, in front of its other tabs.
        const column = options.viewColumn as number;
        if (ui.layout) {
          const group = (ui.layout.groups[column - 1] ??= []);
          const kept = group.filter((tab) => !(tab as { preview?: boolean }).preview);
          group.splice(0, group.length, { input: { uri }, preview: true } as never, ...kept);
        }
        return {
          viewColumn: column,
          document: { uri, version: 1, getText: () => text, lineCount: text.split("\n").length },
          setDecorations: (
            { options }: { options: Record<string, unknown> },
            ranges: vscode.Range[],
          ) => {
            const lines = ranges.map((range): [number, number] => [
              range.start.line + 1,
              range.end.line + 1,
            ]);
            ui.drawn.set(options, lines);
            if (options.backgroundColor) ui.marked.push({ uri: uri.toString(), lines });
          },
          revealRange() {},
        };
      },
      showInformationMessage: async () => undefined,
      showErrorMessage: async () => undefined,
    },
    workspace: {
      openTextDocument: async (uri: vscode.Uri) => {
        const text =
          uri.scheme === "file"
            ? "one\ntwo\nthree\n"
            : await ui.content!.provideTextDocumentContent(uri);
        return { uri, version: 1, getText: () => text, lineCount: text.split("\n").length };
      },
      onDidChangeTextDocument: () => none,
      onDidOpenTextDocument: () => none,
      onDidSaveTextDocument: () => none,
      onDidCloseTextDocument: () => none,
      onDidChangeConfiguration: () => none,
      getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
      workspaceFolders: [{ uri: { scheme: "file", fsPath: process.cwd() } }],
      textDocuments: [],
    },
  };
});

/** desktop: its link, what its host answers and what it was asked. */
const desktop = vi.hoisted(() => ({
  state: "connected",
  paired: true,
  /** How far desktop's clock is ahead of this computer's. */
  clockOffsetMs: 0,
  methods: ["journal.version", "journal.blame", "journal.file"],
  calls: [] as [string, Record<string, unknown>][],
  answers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
  listeners: new Set<() => void>(),
}));

vi.mock("./remote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./remote")>();
  const { RemoteError } = await vi.importActual<typeof import("./remote/link")>("./remote/link");
  const remote = {
    id: "desktop",
    link: {
      get state() {
        return desktop.state;
      },
      get methods() {
        return desktop.methods;
      },
      get clockOffsetMs() {
        return desktop.clockOffsetMs;
      },
    },
    watch: { lastOf: {}, sessions: new Map() },
    client: () => ({
      call: async (method: string, params: Record<string, unknown>) => {
        if (desktop.state !== "connected") throw new RemoteError("away", "desktop is away");
        desktop.calls.push([method, params]);
        const answer = desktop.answers[method];
        if (!answer) throw new Error(`no answer for ${method}`);
        return answer(params);
      },
    }),
  };
  return {
    ...actual,
    activeRemote: () => (desktop.paired ? remote : null),
    onDidChangeRemote: (listener: () => void) => {
      desktop.listeners.add(listener);
      return { dispose: () => desktop.listeners.delete(listener) };
    },
  };
});

import type * as vscode from "vscode";
import { blameRange, episode, event, session } from "../test/fixtures";
import { BlameManager } from "./blame";
import { editingNowOf } from "./codelens";
import { parseVersionUri, VersionContent, versionUri } from "./diff";
import { EditorFeatures } from "./editor";
import type { Lemon } from "./extension";
import { registerFollow } from "./follow";
import { L10n } from "./l10n";
import type { Episode, JournalEvent, Session } from "./shared/journal";

const english = Object.assign(
  {},
  ...["editor", "remote"].map((name) =>
    JSON.parse(readFileSync(join(process.cwd(), `extension/l10n/src/${name}.en.json`), "utf8")),
  ),
) as Record<string, string>;

/** The text of the file on desktop after the edit, and a file only this computer has. */
const ON_DESKTOP = "import x\nconst limit = 3;\nexport { limit };\n";
const HERE = "of this computer\n";

const edit = (id: number, path: string, version: number | null, over: Partial<JournalEvent> = {}) =>
  event({
    id,
    seq: id,
    workspace: "dw",
    session: 4,
    kind: "edit",
    summary: `Edited ${path}`,
    detail: { kind: "edit", path, version, added: 1, removed: 1 } as never,
    ...over,
  });
const reading = (id: number, path: string, summary = `Read ${path}`) =>
  event({
    id,
    seq: id,
    workspace: "dw",
    session: 4,
    kind: "read",
    summary,
    detail: { kind: "read", paths: [path] } as never,
  });

/** The state of the session's episode, whether Follow is on, and whether the person just typed. */
interface Start {
  state: Episode["state"];
  follow: boolean;
  typed: boolean;
}

function start(
  host: "desktop" | "local",
  events: JournalEvent[] = [],
  over: Partial<Session> = {},
  blamed = [blameRange({ event: 21, session: 4, start: 2, end: 2 })],
  { state = "running", follow: on = true, typed = false }: Partial<Start> = {},
) {
  const none = { dispose() {} };
  const workspace = host === "desktop" ? "dw" : "w1";
  const followed = session({
    id: 4,
    host,
    workspace,
    control: "driven",
    tree: "",
    seq: 10,
    ...over,
  });
  const episodes = [episode({ id: 1, number: 3, workspace, session: 4, state })];
  const logs: string[] = [];
  const localCalls: string[] = [];
  const asked: Record<string, unknown>[] = [];
  let changed = () => {};
  const lemon = {
    log: { line: (line: string) => logs.push(line) },
    l10n: new L10n({
      displayLanguage: () => "en",
      setting: () => "en",
      bundle: () => english,
      catalog: () => ({}),
      loaded: () => undefined,
    }),
    service: {
      onDidChange: () => none,
      // As LemonService: only the folders of this computer have a state.
      stateByWorkspace: (id: string) =>
        id === "w1"
          ? {
              id,
              workspace: { id, root: process.cwd() },
              events,
              episodes: new Map(episodes.map((item) => [item.id, item])),
              sessions: new Map(),
            }
          : undefined,
      stateList: () => [{ folder: { path: process.cwd() } }],
      journal: {
        call: async (method: string, params: Record<string, unknown>) => {
          localCalls.push(method);
          if (method === "journal.version")
            return { version: { id: params.id, path: "a.ts", tree: "" }, text: HERE, previous: "" };
          asked.push(params);
          return { ranges: blamed, known: true };
        },
      },
    },
  } as unknown as Lemon;
  const window = {
    onDidChange: (listener: () => void) => {
      changed = listener;
      return none;
    },
    viewColumn: 1 as number | undefined,
    follow: on,
    following: () => window.follow,
    state: {
      selected: {
        host,
        session: followed,
        steps: [],
        episodes,
        events: host === "desktop" ? events : [],
      },
    },
  };
  const content = new VersionContent(lemon);
  ui.content = content;
  const blame = new BlameManager(lemon.service);
  const details = {
    via: async () => undefined,
    ofEvent: async () => undefined,
    sessionSteps: async () => [],
  };
  const editor = new EditorFeatures(lemon.service, blame, details as never, details as never);
  const follow = registerFollow(lemon, window as never, content);
  if (typed) ui.typed!({ kind: 1 });
  changed();
  return {
    logs,
    localCalls,
    /** What `journal.blame` of this computer was asked. */
    asked,
    content,
    window,
    /** The window holds something new of the session. */
    changed: () => changed(),
    /** The window reads new events of the session, and Follow has the time to open. */
    async arrives(...next: JournalEvent[]) {
      events.push(...next);
      changed();
      await vi.advanceTimersByTimeAsync(900);
    },
    dispose() {
      for (const item of follow) item.dispose();
      editor.dispose();
      blame.dispose();
      content.dispose();
    },
  };
}

/** The lens row VS Code shows on a document: every provider of its scheme, by line. */
async function lensRow(uri: string) {
  const doc = {
    uri: parse(uri),
    version: 1,
    lineCount: 4,
    isClosed: false,
    getText: () => ui.shown.at(-1)!.text,
  };
  const scheme = uri.slice(0, uri.indexOf(":"));
  const all = await Promise.all(
    ui.lenses.filter((item) => item.scheme === scheme).map((item) => item.provide(doc)),
  );
  return (all.flat() as vscode.CodeLens[]).map((lens) => ({
    line: lens.range.start.line + 1,
    title: lens.command!.title,
    command: lens.command!.command,
    arguments: lens.command!.arguments,
  }));
}

function parse(uri: string) {
  const [, scheme, path, query] = /^([a-z-]+):\/\/([^?]*)\??(.*)$/.exec(uri)!;
  return { scheme, path, query, toString: () => uri } as unknown as vscode.Uri;
}

/**
 * What VS Code 1.147 draws on a line in a theme: the background, and the edges as top, right,
 * bottom and left. A color the theme leaves out is transparent, so it is not seen.
 */
const THEMES = {
  dark: { "diffEditor.insertedLineBackground": "green", "diffEditor.insertedTextBorder": null },
  hc: { "diffEditor.insertedLineBackground": null, "diffEditor.insertedTextBorder": "bright" },
} as const;
function seen(theme: keyof typeof THEMES, line: number) {
  const values: Record<string, string | null> = THEMES[theme];
  const color = (value: unknown) => {
    const id = (value as { id: string } | undefined)?.id;
    return id === undefined ? null : id in values ? values[id]! : id;
  };
  let background: string | null = null;
  const edges: (string | null)[] = [null, null, null, null];
  for (const [options, ranges] of ui.drawn) {
    if (!ranges.some(([start, end]) => start <= line && line <= end)) continue;
    background ??= color(options.backgroundColor);
    (options.borderWidth as string).split(" ").forEach((width, side) => {
      if (width !== "0") edges[side] ??= color(options.borderColor);
    });
  }
  return { background, edges };
}

function link(state: "connected" | "lost") {
  desktop.state = state;
  for (const listener of [...desktop.listeners]) listener();
}

let running: ReturnType<typeof start> | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  ui.shown = [];
  ui.marked = [];
  ui.drawn.clear();
  ui.commands = [];
  ui.lenses = [];
  ui.tabs = [];
  ui.layout = null;
  ui.handlers.clear();
  desktop.state = "connected";
  desktop.paired = true;
  desktop.clockOffsetMs = 0;
  desktop.methods = ["journal.version", "journal.blame", "journal.file"];
  desktop.calls = [];
  desktop.answers = {
    "journal.version": ({ id }) => ({
      version: { id, path: "src/limit.ts", tree: "" },
      text: ON_DESKTOP,
      previous: "import x\n",
    }),
    "journal.blame": () => ({
      ranges: [
        blameRange({ event: 12, session: 4, start: 1, end: 1 }),
        blameRange({ event: 21, session: 4, start: 2, end: 2 }),
      ],
      known: true,
    }),
    "journal.file": ({ path }) => ({ path, tree: "", text: "as it is now\n", hash: "h", size: 13 }),
  };
});

afterEach(() => {
  running?.dispose();
  running = null;
  vi.useRealTimers();
});

describe("FW8 Follow opens the files a desktop session edits and reads", () => {
  it("opens the version of the edit from desktop, highlights its lines and shows one lens row", async () => {
    running = start("desktop");
    await running.arrives(edit(21, "src/limit.ts", 41));
    expect(ui.shown).toHaveLength(1);
    const [{ uri, text, options }] = ui.shown as [(typeof ui.shown)[0]];
    expect(uri).toBe("lemon-version:///src/limit.ts?ws=dw&v=41&side=after&host=desktop");
    expect(text).toBe(ON_DESKTOP);
    expect(options).toEqual({ viewColumn: 2, preview: true, preserveFocus: true });
    expect(ui.marked).toEqual([{ uri, lines: [[2, 2]] }]);
    expect(ui.commands).toContainEqual(["setContext", "lemon.following", true]);
    // desktop answered; this computer's journal, which has a version 41 of its own, was not asked.
    expect(running.localCalls).toEqual([]);
    expect(desktop.calls.map(([method]) => method)).toEqual(["journal.version", "journal.blame"]);
    expect(desktop.calls[1]![1]).toEqual({
      workspace: "dw",
      tree: "",
      path: "src/limit.ts",
      text: ON_DESKTOP,
    });
    const row = await lensRow(uri);
    const followed = row.filter((lens) => lens.line === 2);
    expect(followed.map((lens) => lens.title).slice(0, 3)).toEqual([
      "Why?",
      "Diff",
      "Revert this edit",
    ]);
    expect(followed.at(-1)!.title).toContain("Editing src/limit.ts");
    expect(followed).toHaveLength(4);
    const target = {
      host: "desktop",
      workspace: "dw",
      event: 21,
      episode: 1,
      path: "src/limit.ts",
    };
    expect(followed[1]!.arguments).toEqual([{ ...target, version: 41 }]);
    expect(followed[2]!.arguments![0]).toMatchObject({
      host: "desktop",
      workspace: "dw",
      event: 21,
    });
    // Highlight and row leave after 10 s, and the lenses of the blame take the row over.
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await lensRow(uri)).some((lens) => lens.title.includes("Editing"))).toBe(false);
  });

  it.each(["desktop", "local"] as const)(
    "says Editing only while the session of %s runs; the highlight and its row stay (section 6.3)",
    async (host) => {
      const path = host === "local" ? "package.json" : "src/limit.ts";
      const arrived = edit(21, path, 41, { workspace: host === "local" ? "w1" : "dw" });
      /** What the row of the edited lines says is being edited, and how many lenses there are. */
      const row = async (uri: string) => {
        const told = editingNowOf(uri)?.path ?? null;
        if (host === "local") return { told, lenses: 0 };
        const lenses = await lensRow(uri);
        const says = lenses.some((lens) => lens.title.includes(`Editing ${path}`));
        expect(says).toBe(told !== null);
        return { told, lenses: lenses.length };
      };
      running = start(host);
      await running.arrives(arrived);
      const { uri } = ui.shown[0]!;
      const before = await row(uri);
      expect(before.told).toBe(path);
      // The turn ends inside the 10 s of the highlight: nothing is being edited any more.
      const { selected } = running.window.state;
      const turn = (state: Session["state"]) => {
        selected.session = { ...selected.session, state };
        running!.changed();
      };
      turn("idle");
      expect(await row(uri)).toEqual({ told: null, lenses: before.lenses });
      // The highlight and the row that carries its actions stay for the rest of the 10 s.
      expect(editingNowOf(uri)?.event).toBe(21);
      expect(ui.drawn.size).toBeGreaterThan(0);
      turn("running");
      expect(await row(uri)).toEqual(before);
      turn("paused");
      expect((await row(uri)).told).toBeNull();
      running.dispose();
      // An edit that opens after its turn has ended never says it.
      ui.shown = [];
      ui.lenses = [];
      running = start(host, [], { state: "ended" });
      await running.arrives(arrived);
      expect(ui.shown).toHaveLength(1);
      expect(ui.drawn.size).toBeGreaterThan(0);
      expect((await row(ui.shown[0]!.uri)).told).toBeNull();
    },
  );

  it.each(["desktop", "local"] as const)(
    "frames the changed lines of a %s session in high contrast, which has no background for them",
    async (host) => {
      const ranges = [blameRange({ event: 21, session: 4, start: 2, end: 3 })];
      desktop.answers["journal.blame"] = () => ({ ranges, known: true });
      running = start(host, [], {}, ranges);
      await running.arrives(
        edit(21, "src/limit.ts", 41, { workspace: host === "desktop" ? "dw" : "w1" }),
      );
      const bar = "lemon.claudeCode";
      expect(seen("hc", 1)).toEqual({ background: null, edges: [null, null, null, null] });
      expect(seen("hc", 2)).toEqual({ background: null, edges: ["bright", "bright", null, bar] });
      expect(seen("hc", 3)).toEqual({ background: null, edges: [null, "bright", "bright", bar] });
      expect(seen("hc", 4)).toEqual({ background: null, edges: [null, null, null, null] });
      // The other themes have the background and the bar, and no frame.
      for (const line of [2, 3])
        expect(seen("dark", line)).toEqual({ background: "green", edges: [null, null, null, bar] });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(ui.drawn.size).toBe(0);
    },
  );

  it.each(["desktop", "local"] as const)(
    "opens the file a read of a %s session names last",
    async (host) => {
      running = start(host);
      const several = reading(21, "src/a.ts");
      several.workspace = host === "desktop" ? "dw" : "w1";
      several.detail = { kind: "read", paths: ["src/a.ts", "src/b.ts", "src/limit.ts"] } as never;
      await running.arrives(several);
      expect(ui.shown.map(({ uri }) => uri.replace(/\?.*/, "").split("/").at(-1))).toEqual([
        "limit.ts",
      ]);
    },
  );

  it("opens a file once its read was let through, not while it waits or when it was refused", async () => {
    running = start("desktop");
    const read = (id: number, seq: number, path: string, more: object) => {
      const event = reading(id, path);
      event.seq = seq;
      event.detail = { kind: "read", paths: [path], ...more } as never;
      return event;
    };
    await running.arrives(read(21, 21, "src/a.ts", { notRead: true }));
    await running.arrives(read(22, 22, "src/b.ts", { notRead: true, declined: true }));
    expect(ui.shown).toEqual([]);
    await running.arrives(read(21, 23, "src/a.ts", {}));
    expect(ui.shown.map(({ uri }) => uri.replace(/\?.*/, "").split("/").at(-1))).toEqual(["a.ts"]);
  });

  it("opens the version of a worktree's file from that worktree", async () => {
    running = start("desktop", [], { tree: "wt/a" });
    await running.arrives(edit(21, "src/limit.ts", 41));
    expect(parseVersionUri(parse(ui.shown[0]!.uri))).toMatchObject({
      host: "desktop",
      tree: "wt/a",
      path: "src/limit.ts",
      version: 41,
    });
    expect(desktop.calls.at(-1)![1]).toMatchObject({ tree: "wt/a" });
  });

  it("opens a file the session reads as it is on desktop now, without a highlight", async () => {
    running = start("desktop");
    await running.arrives(reading(21, "src/limit.ts"));
    expect(ui.shown.map(({ uri, text }) => [uri, text])).toEqual([
      ["lemon-version:///src/limit.ts?ws=dw&v=now&side=after&host=desktop", "as it is now\n"],
    ]);
    expect(desktop.calls).toEqual([["journal.file", { workspace: "dw", path: "src/limit.ts" }]]);
    expect(ui.marked).toEqual([]);
  });

  it("shows the newest stored version of a read file when desktop's host is older, else says why not", async () => {
    desktop.methods = ["journal.version", "journal.blame"];
    desktop.answers["changes.list"] = ({ scope }) => ({
      files:
        (scope as { paths: string[] }).paths[0] === "src/limit.ts"
          ? [{ path: "src/limit.ts", tree: "", head: 40, edits: [] }]
          : [],
    });
    running = start("desktop");
    await running.arrives(reading(21, "src/limit.ts"));
    expect(parseVersionUri(parse(ui.shown[0]!.uri))?.version).toBe(40);
    expect(ui.shown[0]!.text).toBe(ON_DESKTOP);
    await running.arrives(reading(22, "src/other.ts"));
    expect(ui.shown[1]!.text).toContain("LEMON on desktop has no stored text of this file");
    // A search names a folder: such a host cannot tell, so nothing opens.
    await running.arrives(reading(23, "src", "Searched for limit in src"));
    expect(ui.shown).toHaveLength(2);
  });

  it("says that desktop did not store the text of a binary or too large file", async () => {
    desktop.answers["journal.version"] = ({ id }) => ({
      version: { id, path: "logo.png", tree: "" },
      text: null,
      previous: null,
    });
    running = start("desktop");
    await running.arrives(edit(21, "logo.png", 41));
    expect(ui.shown[0]!.text).toBe(english["editor.version.noText"] + "\n");
    expect(running.content.hasNoText(parse(ui.shown[0]!.uri))).toBe(true);
    // No line of that sentence is the agent's.
    expect(ui.marked).toEqual([]);
    expect(await lensRow(ui.shown[0]!.uri)).toEqual([]);
    expect(desktop.calls.map(([method]) => method)).toEqual(["journal.version"]);
  });

  it("opens nothing while the link is down, keeps the open document, and goes on with the newest file", async () => {
    running = start("desktop");
    await running.arrives(edit(21, "src/limit.ts", 41));
    const open = ui.shown[0]!.uri;
    link("lost");
    await running.arrives(edit(22, "src/a.ts", 42), edit(23, "src/b.ts", 43));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ui.shown.map((item) => item.uri)).toEqual([open]);
    // The open document keeps its text: it is read once, and VS Code gets the same text again.
    expect(await running.content.provideTextDocumentContent(parse(open))).toBe(ON_DESKTOP);
    link("connected");
    await vi.advanceTimersByTimeAsync(900);
    expect(ui.shown.slice(1).map((item) => parseVersionUri(parse(item.uri))?.path)).toEqual([
      "src/b.ts",
    ]);
  });

  it("opens the file after the return when the link drops while it is read", async () => {
    running = start("desktop");
    desktop.answers["journal.version"] = () => {
      link("lost");
      throw new Error("cannot open lemon-version:/src/limit.ts");
    };
    await running.arrives(edit(21, "src/limit.ts", 41));
    expect(ui.shown).toEqual([]);
    desktop.answers["journal.version"] = ({ id }) => ({
      version: { id, path: "src/limit.ts", tree: "" },
      text: ON_DESKTOP,
      previous: null,
    });
    link("connected");
    await vi.advanceTimersByTimeAsync(1500);
    expect(ui.shown.map((item) => item.text)).toEqual([ON_DESKTOP]);
    expect(ui.marked).toHaveLength(1);
  });

  it("asks again before a file shows whose text took a moment to arrive", async () => {
    let arrive = () => {};
    desktop.answers["journal.version"] = ({ id }) =>
      new Promise((resolve) => {
        arrive = () =>
          resolve({
            version: { id, path: "src/limit.ts", tree: "" },
            text: ON_DESKTOP,
            previous: null,
          });
      });
    running = start("desktop");
    const window = { input: { viewType: "mainThreadWebview-lemon.session" } };
    const typed = { input: { uri: parse("file:///notes.txt") }, isDirty: false };
    ui.layout = { groups: [[window], [typed]], active: 1 };
    // The person took the tick off meanwhile: nothing more opens.
    await running.arrives(edit(21, "src/limit.ts", 41));
    running.window.follow = false;
    running.changed();
    arrive();
    await vi.advanceTimersByTimeAsync(5000);
    expect(ui.shown).toEqual([]);
    // They typed in that group: the file waits until their text is saved.
    running.window.follow = true;
    await running.arrives(edit(22, "src/limit.ts", 42));
    typed.isDirty = true;
    arrive();
    await vi.advanceTimersByTimeAsync(5000);
    expect(ui.shown).toEqual([]);
    typed.isDirty = false;
    desktop.answers["journal.version"] = ({ id }) => ({
      version: { id, path: "src/limit.ts", tree: "" },
      text: ON_DESKTOP,
      previous: null,
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(ui.shown.map((item) => parseVersionUri(parse(item.uri))?.version)).toEqual([42]);
  });

  it("follows no event from before the selection, no older edit whose record changes, no deleted file and no file outside", async () => {
    // The window reads the session's history after the session was selected.
    running = start("desktop", []);
    await running.arrives(edit(7, "src/old.ts", 7), edit(9, "src/older.ts", 9));
    expect(ui.shown).toEqual([]);
    // Edit 7 got its step: its record is the newest, the edit is not.
    await running.arrives(edit(7, "src/old.ts", 7, { seq: 30 }));
    expect(ui.shown).toEqual([]);
    await running.arrives(
      edit(31, "src/gone.ts", 44, {
        summary: "Deleted src/gone.ts (-3)",
        detail: { kind: "edit", path: "src/gone.ts", version: 44, added: 0, removed: 3 } as never,
      }),
      reading(32, "/etc/hosts"),
      reading(33, "C:\\Users\\x\\notes.txt"),
    );
    expect(ui.shown).toEqual([]);
    await running.arrives(edit(34, "src/new.ts", 45));
    expect(ui.shown).toHaveLength(1);
  });

  it("waits 3 s after the person's last action and opens at most once per 700 ms, as for local files", async () => {
    running = start("desktop");
    ui.typed!({ kind: 1 });
    await running.arrives(edit(21, "src/a.ts", 41));
    await vi.advanceTimersByTimeAsync(2000);
    expect(ui.shown).toEqual([]);
    await running.arrives(edit(22, "src/b.ts", 42));
    expect(ui.shown.map((item) => parseVersionUri(parse(item.uri))?.path)).toEqual(["src/b.ts"]);
  });

  it("leaves a local session as it was: its file, its lines, this computer's blame", async () => {
    running = start("local");
    await running.arrives(edit(21, "package.json", 41, { workspace: "w1" }));
    expect(ui.shown.map((item) => item.uri)).toEqual([
      `file://${join(process.cwd(), "package.json").replaceAll("\\", "/")}`,
    ]);
    expect(ui.marked.map((item) => item.lines)).toEqual([[[2, 2]]]);
    expect(running.localCalls).toEqual(["journal.blame"]);
    expect(desktop.calls).toEqual([]);
  });

  it("opens the followed edit's diff from desktop", async () => {
    running = start("desktop");
    await running.arrives(edit(21, "src/limit.ts", 41));
    await ui.handlers.get("lemon.followDiff")!();
    const [, left, right, title] = ui.commands.find(([id]) => id === "vscode.diff")!;
    expect(String(left)).toBe("lemon-version:///src/limit.ts?ws=dw&v=41&side=before&host=desktop");
    expect(String(right)).toBe("lemon-version:///src/limit.ts?ws=dw&v=41&side=after&host=desktop");
    expect(title).toBe("limit.ts: before ↔ after · desktop");
    expect(running.localCalls).toEqual([]);
  });
});

describe("FW10 Follow opens the file a running session works on when it is selected", () => {
  const HOSTS = ["local", "desktop"] as const;
  /** An edit and a read of the session on `host`, `ago` seconds before now on its own clock. */
  const at = (ago: number) => ({ at: Date.now() + desktop.clockOffsetMs - ago * 1000 });
  const past = (host: string, id: number, path: string, ago: number, over = {}) =>
    edit(id, path, id + 20, { workspace: host === "local" ? "w1" : "dw", ...at(ago), ...over });
  const seen = (host: string, id: number, path: string, ago: number) => ({
    ...reading(id, path),
    workspace: host === "local" ? "w1" : "dw",
    ...at(ago),
  });
  const opened = () =>
    ui.shown.map(({ uri }) =>
      uri.startsWith("file:")
        ? uri.slice(`file://${process.cwd()}/`.length)
        : parseVersionUri(parse(uri))!.path,
    );
  const settle = () => vi.advanceTimersByTimeAsync(4000);

  it.each(HOSTS)("the newest file it edited or read, once (%s)", async (host) => {
    running = start(host, [
      past(host, 5, "package.json", 9),
      past(host, 6, "README.md", 4),
      // Edit 5 got its step: its record is the newest, the edit is not.
      { ...past(host, 5, "package.json", 9), seq: 8 },
    ]);
    await settle();
    expect(opened()).toEqual(["README.md"]);
    // The window tells of itself again: nothing opens twice, and the next file is followed.
    await running.arrives();
    expect(ui.shown).toHaveLength(1);
    await running.arrives(past(host, 21, "CLAUDE.md", 0));
    expect(opened()).toEqual(["README.md", "CLAUDE.md"]);
  });

  it.each(HOSTS)("also when that is a read (%s)", async (host) => {
    running = start(host, [past(host, 5, "package.json", 9), seen(host, 6, "README.md", 30)]);
    await settle();
    expect(opened()).toEqual(["README.md"]);
  });

  it.each(HOSTS)("nothing older than 30 s (%s)", async (host) => {
    running = start(host, [past(host, 5, "package.json", 31)]);
    await settle();
    expect(opened()).toEqual([]);
  });

  // VS Code was started again: the window has the session before it has the session's events.
  it.each(HOSTS)("nothing of before that is read after the selection (%s)", async (host) => {
    running = start(host, []);
    await running.arrives(past(host, 5, "package.json", 240), past(host, 6, "README.md", 230));
    await settle();
    expect(opened()).toEqual([]);
    await running.arrives(past(host, 21, "CLAUDE.md", 0));
    expect(opened()).toEqual(["CLAUDE.md"]);
  });

  it.each(HOSTS)("the file of now that is read after the selection (%s)", async (host) => {
    running = start(host, []);
    await running.arrives(past(host, 5, "package.json", 9), past(host, 6, "README.md", 4));
    await settle();
    expect(opened()).toEqual(["README.md"]);
  });

  it.each(HOSTS)("nothing of an episode that is over (%s)", async (host) => {
    running = start(host, [past(host, 5, "package.json", 2)], {}, undefined, { state: "done" });
    await settle();
    expect(opened()).toEqual([]);
  });

  it.each(HOSTS)("nothing of a session that ended (%s)", async (host) => {
    running = start(host, [past(host, 5, "package.json", 2)], { state: "ended", ended: 1 });
    await settle();
    expect(opened()).toEqual([]);
  });

  it.each(HOSTS)("not before the person has stopped typing for 3 s (%s)", async (host) => {
    running = start(host, [past(host, 5, "package.json", 2)], {}, undefined, { typed: true });
    await vi.advanceTimersByTimeAsync(2900);
    expect(opened()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(opened()).toEqual(["package.json"]);
  });

  it.each(HOSTS)("not when Follow is switched on later (%s)", async (host) => {
    running = start(host, [past(host, 5, "package.json", 2)], {}, undefined, { follow: false });
    running.window.follow = true;
    await running.arrives();
    await settle();
    expect(opened()).toEqual([]);
  });

  it.each(HOSTS)("again when the person comes back to the session (%s)", async (host) => {
    running = start(host, [past(host, 5, "package.json", 2)]);
    await settle();
    const { selected } = running.window.state;
    running.window.state.selected = null as never;
    await running.arrives();
    running.window.state.selected = selected;
    await running.arrives();
    expect(opened()).toEqual(["package.json", "package.json"]);
  });

  it("measures the age of a desktop file by desktop's clock", async () => {
    desktop.clockOffsetMs = 3_600_000;
    running = start("desktop", [past("desktop", 5, "src/limit.ts", 3)]);
    await settle();
    expect(opened()).toEqual(["src/limit.ts"]);
    running.dispose();
    ui.shown = [];
    running = start("desktop", [past("desktop", 5, "src/limit.ts", 40)]);
    await settle();
    expect(opened()).toEqual([]);
  });
});

describe("FW9 Follow never covers a LEMON tab", () => {
  const lemon = (kind: string) => ({ input: { viewType: `mainThreadWebview-lemon.${kind}` } });
  const code = (name: string) => ({ input: { uri: parse(`file:///${name}`) } });
  const front = () => ui.layout!.groups.map((tabs) => tabs[0]?.input);
  /** Follow with the groups `groups`, group `active` active, and the window in group `column`. */
  function follow(groups: { input: unknown }[][], active: number, column?: number) {
    ui.layout = { groups, active };
    running = start("local");
    running.window.viewColumn = column;
    let id = 20;
    return async (path: string) => {
      await running!.arrives(edit(++id, path, id, { workspace: "w1" }));
      return ui.shown.at(-1)!.options.viewColumn;
    };
  }

  it.each(["session", "mapPanel", "changes", "impact", "revert", "run"])(
    "three edits leave lemon.%s in front, in one group",
    async (kind) => {
      const tab = lemon(kind);
      const edits = follow([[tab]], 1);
      for (const path of ["package.json", "README.md", "CLAUDE.md"])
        expect(await edits(path)).toBe(2);
      expect(front()[0]).toBe(tab.input);
      // One preview tab is reused.
      expect(ui.layout!.groups.map((tabs) => tabs.length)).toEqual([1, 1]);
    },
  );

  it("two groups: the group beside the tab, also when the session window is hidden behind it", async () => {
    const [map, mine] = [lemon("mapPanel"), code("mine.ts")];
    const edits = follow([[map, lemon("session")], [mine]], 1);
    expect(await edits("package.json")).toBe(2);
    expect(front()[0]).toBe(map.input);
  });

  it("two groups: a new one when the tab is the last, and that one from then on", async () => {
    const [map, mine] = [lemon("mapPanel"), code("mine.ts")];
    const edits = follow([[mine], [map]], 2);
    expect(await edits("package.json")).toBe(3);
    expect(await edits("README.md")).toBe(3);
    expect(front().slice(0, 2)).toEqual([mine.input, map.input]);
  });

  it("two groups: beside the map that stands beside the session window", async () => {
    const [window, map] = [lemon("session"), lemon("mapPanel")];
    const edits = follow([[window], [map]], 1, 1);
    expect(await edits("package.json")).toBe(3);
    expect(front().slice(0, 2)).toEqual([window.input, map.input]);
  });

  it("three groups: the group Follow used last, wherever it moved to", async () => {
    const [map, mine] = [lemon("mapPanel"), code("mine.ts")];
    const edits = follow([[code("a.ts")], [mine], [code("b.ts")]], 3);
    expect(await edits("package.json")).toBe(3);
    // The person closes the first group and opens the map in the one that is second now.
    ui.layout!.groups.splice(0, 1);
    ui.layout!.groups.splice(0, 0, [map]);
    ui.layout!.groups.push([code("c.ts")]);
    ui.layout!.active = 1;
    expect(await edits("README.md")).toBe(3);
    ui.layout!.groups.splice(1, 1);
    expect(await edits("CLAUDE.md")).toBe(2);
    expect(front()[0]).toBe(map.input);
  });

  it("three groups: not a group whose front the person gave to a LEMON tab since", async () => {
    const edits = follow([[lemon("mapPanel")], [code("a.ts")], [code("b.ts")]], 1);
    expect(await edits("package.json")).toBe(2);
    const changes = lemon("changes");
    ui.layout!.groups[1]!.unshift(changes);
    expect(await edits("README.md")).toBe(3);
    expect(front()[1]).toBe(changes.input);
  });
});

describe("a lemon-version document names the computer it is read from (section 6.8)", () => {
  it("reads a URI without a host, as a stored tab has it, from this computer", async () => {
    running = start("desktop");
    const uri = versionUri("w1", 41, "after", "a.ts");
    expect(uri.query).toBe("ws=w1&v=41&side=after");
    expect(await running.content.provideTextDocumentContent(uri)).toBe(HERE);
    expect(running.localCalls).toEqual(["journal.version"]);
    expect(desktop.calls).toEqual([]);
    // The same workspace and version on desktop are another file.
    const there = versionUri("w1", 41, "after", "a.ts", "desktop");
    expect(await running.content.provideTextDocumentContent(there)).toBe(ON_DESKTOP);
  });

  it("says in a stored tab that desktop does not answer, and reads the text when it is back", async () => {
    running = start("desktop");
    const uri = versionUri("dw", 41, "after", "src/limit.ts", "desktop");
    link("lost");
    // A document that opens now fails instead of taking the place of the open one.
    await expect(running.content.provideTextDocumentContent(uri)).rejects.toThrow();
    ui.tabs = [{ input: { uri } }];
    expect(await running.content.provideTextDocumentContent(uri)).toBe(
      english["editor.version.waiting"] + "\n",
    );
    const again: string[] = [];
    running.content.onDidChange((changed) => again.push(changed.toString()));
    link("connected");
    expect(again).toEqual([uri.toString()]);
    expect(await running.content.provideTextDocumentContent(uri)).toBe(ON_DESKTOP);
    expect(running.content.hasNoText(uri)).toBe(false);
  });

  it("knows no other host, and no current text of a file of this computer", () => {
    const query = (text: string) => parseVersionUri(parse(`lemon-version:///a.ts?${text}`));
    expect(query("ws=w1&v=4&side=after&host=other")).toBeNull();
    expect(query("ws=w1&v=now&side=after")).toBeNull();
    expect(query("ws=w1&v=now&side=after&host=desktop")).toMatchObject({ version: null });
    expect(query("ws=w1&v=4&side=after")).toMatchObject({ host: "local", tree: "", version: 4 });
  });
});

describe("FW11 an edit in another worktree of the repository opens that worktree's file", () => {
  const inTree = (id: number, tree: string, version: number) =>
    edit(id, "a.ts", version, {
      detail: { kind: "edit", path: "a.ts", version, added: 1, removed: 1, tree } as never,
    });
  const local = (event: JournalEvent) => ({ ...event, workspace: "w1" });

  it("on this computer, and reads who wrote it there; its own tree's file stays closed", async () => {
    running = start("local");
    await running.arrives(local(inTree(21, "wt", 41)));
    expect(ui.shown.map((item) => decodeURIComponent(item.uri))).toEqual([
      expect.stringMatching(/[\\/]wt[\\/]a\.ts$/),
    ]);
    expect(running.asked.map((params) => params.tree)).toEqual(["wt"]);
  });

  it("opens nothing for a worktree that is no folder of this window", async () => {
    running = start("local");
    await running.arrives(local(inTree(21, "../beside", 41)));
    expect(ui.shown).toEqual([]);
  });

  it("opens the main folder's file for a session that works in a worktree", async () => {
    running = start("local", [], { tree: "wt" });
    await running.arrives(local(inTree(21, "", 41)));
    expect(ui.shown.map((item) => decodeURIComponent(item.uri))).toEqual([
      expect.not.stringMatching(/[\\/]wt[\\/]/),
    ]);
    expect(running.asked.map((params) => params.tree)).toEqual([""]);
  });

  it("on desktop, with the tree in the address and in the question", async () => {
    running = start("desktop");
    await running.arrives(inTree(21, "../wt", 41));
    expect(ui.shown.map((item) => item.uri)).toEqual([
      expect.stringContaining(`tree=${encodeURIComponent("../wt")}`),
    ]);
    expect(desktop.calls.find(([method]) => method === "journal.blame")![1].tree).toBe("../wt");
  });
});
