// What the window says of a session it reads (docs/extension.md sections 6.3, 6.4 and 6.10): what
// became of each file, a session that cannot be read, a session that ended while a request waited,
// the number of its Run, the approval rules after one is changed, and the risks of a whole session.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostError } from "../client";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import { MapPanels } from "../mapPanel";
import type { JournalEvent, Session } from "../shared/journal";
import type { Language, Messages } from "../shared/l10n";
import type { RiskCount, RiskSignal } from "../shared/session";
import { SessionWindow } from "./index";
import {
  buildRows,
  detailState,
  knownChanges,
  listedSession,
  pendingOf,
  type SessionDetails,
} from "./journal";

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    window: { ...actual.window, showErrorMessage: async () => undefined },
    workspace: {
      onDidChangeConfiguration: () => ({ dispose() {} }),
      getConfiguration: () => ({ get: () => undefined }),
      textDocuments: [],
      workspaceFolders: undefined,
    },
  };
});

type Answers = Record<string, (params: Record<string, unknown>) => unknown>;
const desktop = vi.hoisted(() => ({
  on: false,
  rows: [] as unknown[],
  link: { state: "connected", reconciled: null, uncertain: null } as Record<string, unknown>,
  last: 5,
  answers: {} as Answers,
}));

vi.mock("../remote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../remote")>();
  const remote = {
    id: "desktop",
    link: desktop.link,
    client: () => ({
      call: (method: string, params: object) => ask(desktop.answers, method, params),
    }),
    workspaces: () => [],
    workspace: () => undefined,
    local: <T extends object>(record: T) => ({ ...record, host: "desktop" }),
    uncertain: () => null,
    kick() {},
    rows: () => desktop.rows,
    view: () => ({ id: "desktop", label: "desktop", state: desktop.link.state }),
    get watch() {
      return { lastOf: { dw1: desktop.last } };
    },
  };
  return {
    ...actual,
    activeRemote: () => (desktop.on ? remote : null),
    onDidChangeRemote: () => ({ dispose() {} }),
  };
});

const calls: [string, Record<string, unknown>][] = [];
async function ask(answers: Answers, method: string, params: object): Promise<unknown> {
  calls.push([method, params as Record<string, unknown>]);
  const answer = answers[method];
  if (!answer) throw new HostError("invalid", `not in this test: ${method}`, true);
  return answer(params as Record<string, unknown>);
}
const asked = (method: string) => calls.filter(([name]) => name === method).length;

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

function session(id: number, over: object = {}): Session {
  return {
    id,
    seq: 10,
    workspace: "w1",
    actor: "codex",
    tool: "codex",
    title: `Session ${id}`,
    state: "running",
    control: "driven",
    host: "local",
    started: 1,
    updated: 100,
    ended: null,
    now: null,
    process: null,
    usage: null,
    run: null,
    counts: { edits: 0, commands: 0, failures: 0 },
    ...over,
  } as unknown as Session;
}
const asks = {
  activity: "approval",
  since: 50,
  text: { code: "now.approvalRun", args: { command: "npm install" }, text: "Waiting" },
};
/** Ended while its request waited: the host sent the session before it expired the request. */
const cancelled = (over: object = {}) =>
  session(1, {
    state: "ended",
    ended: 100,
    process: { state: "ended" },
    now: asks,
    ...over,
  });

let after = 0;
let sessions = new Map<number, Session>();
let events: JournalEvent[] = [];
let answers: Answers = {};
const poke = new vscode.EventEmitter<void>();

function fakeLemon(): Lemon {
  const state = {
    id: "w1",
    workspace: { id: "w1", root: "/tmp/shop", name: "shop", seq: 1 },
    folder: { path: "/tmp/shop", name: "shop" },
    get after() {
      return after;
    },
    get events() {
      return events;
    },
    sessions,
    episodeList: () => [],
    tree: "",
  };
  const memento = {
    keys: () => [],
    get: (key: string, fallback?: unknown) => (key === "lemon.firstRun" ? true : fallback),
    update: async () => undefined,
  };
  return {
    context: {
      extensionUri: vscode.Uri.file("/ext"),
      // The prices LEMON ships are read from here.
      extensionPath: join(process.cwd(), "extension"),
      globalState: memento,
      workspaceState: memento,
    },
    log: { line: () => undefined },
    l10n: new L10n({
      displayLanguage: () => "en",
      setting: () => "en",
      bundle: (language) => bundles[language],
      catalog: () => ({}),
      loaded: () => undefined,
    }),
    service: {
      status: "connected",
      client: {
        call: (method: string, params: object) => ask(answers, method, params),
        onState: () => undefined,
      },
      flow: { call: (method: string, params: object) => ask(answers, method, params) },
      stateList: () => [state],
      stateByWorkspace: (id: string) => (id === "w1" ? state : undefined),
      onDidChange: poke.event,
      pollNow: () => undefined,
      latency: { rendered: () => undefined },
    },
  } as unknown as Lemon;
}

const open: SessionWindow[] = [];
async function openWindow(selected: { host: string; session: number } | null) {
  const lemon = fakeLemon();
  new MapPanels(lemon);
  const win = new SessionWindow(lemon);
  open.push(win);
  Object.assign(win as unknown as Record<string, unknown>, {
    panel: { visible: true, webview: { postMessage: async () => true }, dispose() {} },
    ready: true,
    startChosen: true,
  });
  if (selected) win.select(selected);
  await settle(win);
  return win;
}
async function settle(win: SessionWindow) {
  for (let turn = 0; turn < 3; turn++) {
    await win.refresh();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
const local = (id = 1) => ({ host: "local", session: id });

function detail(of: Session, over: Partial<SessionDetails> = {}): SessionDetails {
  return {
    session: of,
    episodes: [],
    events: [],
    decisions: [],
    steps: [],
    approvals: [],
    questions: [],
    ...over,
  };
}
const edit = (id: number, path: string, added = 1, removed = 0) =>
  ({
    id,
    seq: id,
    session: 1,
    at: id,
    detail: { kind: "edit", path, added, removed, version: id },
  }) as unknown as JournalEvent;

/** A file of `changes.list` with the events of its edits. */
const listed = (path: string, status: string, edits: number[], added = 1, removed = 0) => ({
  path,
  tree: "",
  status,
  added,
  removed,
  edits: edits.map((event) => ({ event })),
});

beforeEach(() => {
  after = 20;
  sessions = new Map([[1, session(1)]]);
  events = [];
  calls.length = 0;
  answers = {
    "journal.sessions": () => ({ sessions: [] }),
    "journal.session": () => detail(sessions.get(1)!),
    "approval.rules": () => ({ rules: [] }),
  };
  events = [];
  Object.assign(desktop, { on: false, rows: [], last: 5, answers: {} });
  desktop.link.state = "connected";
});
afterEach(() => {
  vi.useRealTimers();
  for (const win of open.splice(0)) {
    (win as unknown as { panel: unknown }).panel = null;
    win.dispose();
  }
});

describe("CHANGES of the selected session (S9)", () => {
  it("says what became of each file, from its first and last version", () => {
    const events = [
      edit(1, "new.ts", 3),
      edit(2, "old.ts", 2, 5),
      edit(3, "gone.ts", 0, 9),
      edit(4, "new.ts", 1),
      edit(5, "moved.ts", 4),
    ];
    const moved = listed("moved.ts", "added", [5], 4);
    const shown = detailState(
      detail(session(1), { events }),
      true,
      false,
      knownChanges(
        [
          listed("new.ts", "added", [1, 4], 4),
          listed("old.ts", "modified", [2], 2, 5),
          listed("gone.ts", "deleted", [3], 0, 9),
          moved,
          // Changed outside LEMON while the session ran: no edit of the session.
          listed("other.ts", "modified", [], 7, 7),
        ] as never,
        [moved] as never,
      ),
    );
    expect(shown.changes).toEqual([
      { path: "new.ts", tree: "", added: 4, removed: 0, status: "added" },
      { path: "old.ts", tree: "", added: 2, removed: 5, status: "modified" },
      { path: "gone.ts", tree: "", added: 0, removed: 9, status: "deleted" },
      { path: "moved.ts", tree: "", added: 4, removed: 0, status: "renamed" },
    ]);
    // Its status has not come yet.
    expect(detailState(detail(session(1), { events }), true, false).changes[0]!.status).toBe(
      "modified",
    );
  });

  it("asks the host for them, once for each new edit, and never waits for the answer", async () => {
    const events = [edit(1, "new.ts")];
    let answer: (value: unknown) => void = () => undefined;
    answers["journal.session"] = () => detail(sessions.get(1)!, { events: [...events] });
    answers["changes.list"] = () => new Promise((resolve) => (answer = resolve));
    const win = await openWindow(local());
    expect(win.state.selected?.changes).toMatchObject([{ path: "new.ts", status: "modified" }]);
    expect(calls.find(([method]) => method === "changes.list")![1]).toEqual({
      workspace: "w1",
      scope: { session: 1 },
    });
    answer({ files: [listed("new.ts", "added", [1])], groups: [], totals: {} });
    await settle(win);
    expect(win.state.selected?.changes).toMatchObject([{ path: "new.ts", status: "added" }]);

    // A newer record without an edit asks nothing; another edit does, and what is known stays.
    sessions.set(1, session(1, { seq: 11 }));
    await settle(win);
    expect(asked("changes.list")).toBe(1);
    events.push(edit(2, "b.ts"));
    sessions.set(1, session(1, { seq: 12 }));
    await settle(win);
    expect(asked("changes.list")).toBe(2);
    expect(win.state.selected?.changes.map((file) => file.status)).toEqual(["added", "modified"]);
  });

  it("lists the files of a long session whole, with what the answer does not count yet", async () => {
    // The host sends the newest 500 of its 602 events: the first two edits are not among them.
    const said = (id: number) =>
      ({ id, seq: id, session: 1, at: id, detail: { kind: "message", text: "" } }) as never;
    const all = [
      edit(1, "first.ts", 30),
      edit(2, "both.ts", 5, 2),
      ...Array.from({ length: 599 }, (_, index) => said(index + 3)),
      edit(602, "both.ts", 1),
    ];
    const counted = { edits: 3, commands: 0, failures: 0 };
    sessions.set(1, session(1, { counts: counted }));
    answers["journal.session"] = () => detail(sessions.get(1)!, { events: all.slice(-500) });
    let files = [
      listed("first.ts", "added", [1], 30),
      listed("both.ts", "modified", [2, 602], 6, 2),
    ];
    answers["changes.list"] = () => ({ files, groups: [], totals: {} });
    const win = await openWindow(local());
    await settle(win);
    const rows = () =>
      win.state.selected?.changes.map(({ path, status, added, removed }) => [
        path,
        status,
        added,
        removed,
      ]);
    expect(win.state.selected?.events).toHaveLength(500);
    expect(rows()).toEqual([
      ["first.ts", "added", 30, 0],
      ["both.ts", "modified", 6, 2],
    ]);

    // The next edits are added at once, and counted once when the host's answer has them too.
    answers["changes.list"] = () => new Promise(() => undefined);
    all.push(edit(603, "first.ts", 2), edit(604, "third.ts", 9));
    sessions.set(1, session(1, { seq: 11, counts: { ...counted, edits: 5 } }));
    await settle(win);
    expect(rows()).toEqual([
      ["first.ts", "added", 32, 0],
      ["both.ts", "modified", 6, 2],
      ["third.ts", "modified", 9, 0],
    ]);
    files = [
      listed("first.ts", "added", [1, 603], 32),
      listed("both.ts", "modified", [2, 602], 6, 2),
      listed("third.ts", "added", [604], 9),
    ];
    answers["changes.list"] = () => ({ files, groups: [], totals: {} });
    all.push(edit(605, "third.ts", 1));
    sessions.set(1, session(1, { seq: 12, counts: { ...counted, edits: 6 } }));
    await settle(win);
    expect(rows()).toEqual([
      ["first.ts", "added", 32, 0],
      ["both.ts", "modified", 6, 2],
      ["third.ts", "added", 10, 0],
    ]);
  });

  it("asks for them also when no loaded event is an edit", async () => {
    const events = [{ id: 900, seq: 900, session: 1, at: 900, detail: { kind: "message" } }];
    sessions.set(1, session(1, { counts: { edits: 1, commands: 0, failures: 0 } }));
    answers["journal.session"] = () => detail(sessions.get(1)!, { events: events as never });
    answers["changes.list"] = () => ({ files: [listed("early.ts", "added", [4], 3)] });
    const win = await openWindow(local());
    await settle(win);
    expect(win.state.selected?.changes).toEqual([
      { path: "early.ts", tree: "", added: 3, removed: 0, status: "added" },
    ]);
  });

  it("calls a new file with the whole text of a deleted one renamed, another copy of it new", async () => {
    const files = [
      listed("src/limits.ts", "added", [1], 2),
      listed("src/copy.ts", "added", [2], 2),
      listed("src/other.ts", "added", [3], 2),
      listed("limits.ts", "deleted", [4], 0, 2),
      listed("short.ts", "added", [5], 1),
    ];
    const events = files.map((file, index) => edit(index + 1, file.path, file.added, file.removed));
    const text: Record<string, string> = {
      "src/limits.ts": "a\nb\n",
      "src/copy.ts": "a\nb\n",
      "src/other.ts": "a\nc\n",
      "limits.ts": "a\nb\n",
    };
    answers["journal.session"] = () => detail(sessions.get(1)!, { events });
    answers["changes.list"] = () => ({ files, groups: [], totals: {} });
    answers["changes.file"] = (params) => {
      const path = params.path as string;
      return {
        ...files.find((file) => file.path === path)!,
        baseText: path === "limits.ts" ? text[path] : null,
        headText: path === "limits.ts" ? null : text[path],
      };
    };
    const win = await openWindow(local());
    await settle(win);
    expect(win.state.selected?.changes.map(({ path, status }) => [path, status])).toEqual([
      ["src/limits.ts", "renamed"],
      ["src/copy.ts", "added"],
      ["src/other.ts", "added"],
      ["limits.ts", "deleted"],
      ["short.ts", "added"],
    ]);
    // A file of another length is not compared.
    const read = calls.filter(([method]) => method === "changes.file").map(([, p]) => p.path);
    expect(read).not.toContain("short.ts");
  });
});

describe("a session that cannot be read (S13)", () => {
  it("is named with the reason, and read again when the person asks", async () => {
    let broken = true;
    answers["journal.session"] = () => {
      if (broken) throw new HostError("internal", "The journal could not be read.", true);
      return detail(sessions.get(1)!);
    };
    const win = await openWindow(local());
    expect(win.state.selected).toBeNull();
    expect(win.state.unreadable).toEqual({
      host: "local",
      session: 1,
      title: "Session 1",
      reason: "The journal could not be read.",
    });
    // It is not asked again with every state.
    const before = asked("journal.session");
    await settle(win);
    expect(asked("journal.session")).toBe(before);

    broken = false;
    await win.receive({ type: "readSession", host: "local", session: 1 });
    await settle(win);
    expect(win.state.unreadable).toBeUndefined();
    expect(win.state.selected?.session.id).toBe(1);
  });

  it("is read again on its own when it changes, and says nothing of another session", async () => {
    answers["journal.session"] = (params) => {
      if (params.id === 1 && sessions.get(1)!.seq === 10) throw new HostError("internal", "No.");
      return detail(sessions.get(params.id as number)!);
    };
    sessions.set(2, session(2));
    const win = await openWindow(local());
    expect(win.state.unreadable).toMatchObject({
      reason: "The LEMON host did not answer.",
      silent: true,
    });
    win.select(local(2));
    await settle(win);
    expect(win.state.unreadable).toBeUndefined();
    expect(win.state.selected?.session.id).toBe(2);
    win.select(local(1));
    sessions.set(1, session(1, { seq: 11 }));
    await settle(win);
    expect(win.state.selected?.session.id).toBe(1);
  });

  it("of desktop says that desktop does not answer while its link is down", async () => {
    desktop.on = true;
    desktop.link.state = "lost";
    desktop.rows = [
      {
        host: "desktop",
        session: session(4, { workspace: "dw1", host: "desktop" }),
        pending: 0,
        group: "running",
      },
    ];
    const win = await openWindow({ host: "desktop", session: 4 });
    expect(win.state.unreadable).toMatchObject({
      host: "desktop",
      session: 4,
      reason: "desktop does not answer. LEMON reads the session once it is back.",
      silent: true,
    });
    desktop.link.state = "connected";
    desktop.answers["journal.session"] = () => detail(session(4, { workspace: "dw1" }));
    await settle(win);
    expect(win.state.unreadable).toBeUndefined();
    expect(win.state.selected?.host).toBe("desktop");
  });
});

describe("a session that ended while a request waited (G8-VERDICT, Cancel Run)", () => {
  it.each([
    ["ended", {}],
    ["was stopped", { process: { state: "ended" } }],
    ["failed", { process: { state: "failed" } }],
    ["was cut off by a new host", { process: { state: "interrupted" } }],
  ])("one that %s waits for nothing", (_, over) => {
    const record = cancelled(over);
    expect(pendingOf(record)).toBe(0);
    const state = { id: "w1", events: [], sessions: new Map([[1, record]]) };
    const [row] = buildRows([state as never], new Map(), 200);
    expect(row).toMatchObject({ pending: 0, session: { now: { activity: "ended", since: 100 } } });
    expect(row!.session.now!.text.code).toBe("now.ended");
  });

  it("lists nothing of a session of no agent once it is over, and still counts one that waits", () => {
    expect(listedSession(cancelled({ actor: "other" }))).toBe(false);
    expect(listedSession(session(1, { actor: "other", now: asks }))).toBe(true);
    expect(pendingOf(session(1, { now: asks }))).toBe(1);
    expect(pendingOf(session(1, { process: { state: "waiting" } }))).toBe(1);
  });

  it("shows no card for its request, and reads the request again once the host expired it", async () => {
    const request = { id: "a1", state: "pending", risk: [] };
    sessions.set(1, session(1, { now: asks, process: { state: "waiting" } }));
    answers["journal.session"] = () =>
      detail(sessions.get(1)!, { approvals: [{ ...request } as never] });
    const win = await openWindow(local());
    expect(win.state.sessions[0]!.pending).toBe(1);

    sessions.set(1, cancelled({ seq: 11 }));
    after = 21;
    await settle(win);
    expect(win.state.selected!.approvals.map((item) => item.state)).toEqual(["expired"]);
    expect(win.state.sessions[0]!.pending).toBe(0);
    expect(win.state.selected!.session.now!.activity).toBe("ended");

    // The host tells the session again when it expires its request, and the window reads it then:
    // not for what else moves the journal while a request waits.
    const read = asked("journal.session");
    after = 22;
    await settle(win);
    expect(asked("journal.session")).toBe(read);
    request.state = "expired";
    sessions.set(1, cancelled({ seq: 23 }));
    after = 23;
    await settle(win);
    expect(asked("journal.session")).toBe(read + 1);
  });

  it("of desktop waits for nothing either", async () => {
    desktop.on = true;
    desktop.rows = [
      {
        host: "desktop",
        session: cancelled({ workspace: "dw1", host: "desktop" }),
        pending: 0,
        group: "running",
      },
    ];
    const win = await openWindow(null);
    expect(win.state.sessions[1]!.session.now!.activity).toBe("ended");
  });
});

describe("the tests' mark of the small map (section 12.7, EVRUN fault 4)", () => {
  const graph = {
    nodes: [
      { id: "m:src/", level: "module", path: "src", open: false },
      { id: "t:tests", level: "tests", path: "tests", open: false },
    ],
    edges: [],
    entries: [],
    indexing: null,
  };
  const now = Date.now();
  const at = (id: number, of: number, detail: object, ago: number) =>
    ({
      id,
      seq: id,
      session: of,
      at: now - ago,
      files: [],
      detail,
    }) as unknown as JournalEvent;
  const edited = (id: number, of: number, ago: number) =>
    at(id, of, { kind: "edit", path: "src/a.ts", added: 1, removed: 0, version: id }, ago);
  const checked = (id: number, of: number, ago: number) =>
    at(
      id,
      of,
      { kind: "command", command: "npm test", check: true, failed: false, output: "" },
      ago,
    );
  // The agent of session 1 edits and tests; then the person, session 2, edits the same file.
  const mine = [edited(11, 1, 5000), checked(12, 1, 4000)];
  const yours = edited(13, 2, 3000);
  const marks = (win: SessionWindow) =>
    win.state.miniMap?.overlays.checks.map((check) => [check.node, check.state]);

  beforeEach(() => {
    sessions.set(1, session(1, { episodes: [] }));
    sessions.set(2, session(2, { actor: "person", tool: "person", episodes: [] }));
    answers["flow.graph"] = () => graph;
    answers["journal.session"] = () => detail(sessions.get(1)!, { events: mine });
  });

  it("is that of the whole folder beside a session", async () => {
    events = [...mine, yours];
    const win = await openWindow(local());
    expect(marks(win)).toEqual([["m:src/", "stale"]]);
    expect(win.state.miniMap!.overlays.path?.session).toBe(1);
    expect(win.state.miniMap!.overlays.editing).toEqual([]);
  });

  it("is the same on the start page, where no session has a ring or a path", async () => {
    events = [...mine, yours];
    const win = await openWindow(null);
    expect(win.state.selected).toBeNull();
    expect(marks(win)).toEqual([["m:src/", "stale"]]);
    expect(win.state.miniMap!.overlays).toMatchObject({ path: null, editing: [], reading: [] });
  });

  it("is of the folder that is open, as in the sidebar", async () => {
    await openWindow(null);
    expect(calls.find(([method]) => method === "flow.graph")![1]).toEqual({
      workspace: "w1",
      folder: "/tmp/shop",
      level: "module",
    });
  });

  it("is that of desktop's whole journal beside a session of desktop", async () => {
    desktop.on = true;
    const there = { workspace: "dw1", host: "desktop", episodes: [] };
    desktop.rows = [
      { host: "desktop", session: session(1, there), pending: 0, group: "running" },
    ] as unknown[];
    desktop.answers = {
      "flow.graph": () => graph,
      "journal.session": () => detail(session(1, there), { events: mine }),
      "journal.status": () => ({ seq: 13 }),
      "journal.sessions": () => ({
        sessions: [session(1, there), session(2, { ...there, actor: "person", tool: "person" })],
      }),
      "journal.episodes": () => ({ episodes: [] }),
      "journal.decisions": () => ({ decisions: [] }),
      "journal.since": (params) => ({
        events: [...mine, yours].filter((event) => event.seq > (params.after as number)),
        sessions: [],
        episodes: [],
        decisions: [],
        last: 13,
        more: false,
      }),
    };
    const win = await openWindow({ host: "desktop", session: 1 });
    await vi.waitFor(async () => {
      await settle(win);
      expect(marks(win)).toEqual([["m:src/", "stale"]]);
    });
    expect(win.state.miniMap!.overlays.path?.session).toBe(1);
    // A folder of this computer means nothing to desktop.
    const asked = calls.filter(([method]) => method === "flow.graph").map(([, params]) => params);
    expect(asked).toContainEqual({ workspace: "dw1", level: "module" });
  });
});

describe("what the workspace used today (section 17.3)", () => {
  const used = (billing: string, costUsd: number | null = null) => ({
    input: 1_000_000,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    costUsd,
    billing,
    models: [
      {
        model: "claude-sonnet-5",
        input: 1_000_000,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        costUsd,
      },
    ],
  });
  /** Three sessions of today: two of the subscription, one with an API key. */
  const day = () => ({
    usage: used("mixed"),
    bySession: [
      { session: 1, usage: used("subscription") },
      { session: 2, usage: used("subscription") },
      { session: 3, usage: used("api", 1.5) },
    ],
  });
  const today = (win: SessionWindow) => win.state.selected?.today;

  it.each([
    ["subscription", 4],
    ["api", 1.5],
  ])("is shown in a session of this computer paid by %s", async (billing, costUsd) => {
    sessions.set(1, session(1, { usage: used(billing) }));
    answers["usage.show"] = day;
    const win = await openWindow(local());
    expect(today(win)).toEqual({ host: "local", costUsd, unpriced: 0 });
    expect(asked("usage.show")).toBe(1);
  });

  it("is shown in a subscription session of desktop, from desktop's own journal", async () => {
    const far = session(9, { workspace: "dw1", host: "desktop", usage: used("subscription") });
    desktop.on = true;
    desktop.rows = [{ host: "desktop", session: far, pending: 0, group: "running" }];
    desktop.answers["journal.session"] = () => detail(far);
    desktop.answers["usage.show"] = day;
    const win = await openWindow({ host: "desktop", session: 9 });
    expect(today(win)).toEqual({ host: "desktop", costUsd: 4, unpriced: 0 });
    expect(asked("usage.show")).toBe(1);
  });

  it("is not asked for where nobody knows who pays", async () => {
    sessions.set(1, session(1, { usage: used("unknown") }));
    answers["usage.show"] = day;
    const win = await openWindow(local());
    expect(today(win) ?? null).toBeNull();
    expect(asked("usage.show")).toBe(0);
  });
});

describe("the number of a session's Run", () => {
  it("is read from the host of the session, also for a Run the list leaves out", async () => {
    sessions = new Map([
      [1, session(1, { run: "cr-a9eff6b38133455a" })],
      [2, session(2, { run: "cr-old" })],
      [3, session(3, { run: "cr-gone" })],
    ]);
    answers["coderun.list"] = () => ({
      runs: [{ id: "cr-a9eff6b38133455a", number: 1, title: "Export as CSV", state: "running" }],
    });
    answers["coderun.show"] = ({ run }) => {
      if (run === "cr-old") return { id: "cr-old", number: 12, title: "An old one" };
      throw new HostError("not_found", "No such Run.", true);
    };
    const win = await openWindow(local());
    expect(win.state.runNumbers).toEqual({ "cr-a9eff6b38133455a": 1, "cr-old": 12 });
    // The rows of the Runs (section 6.3); the session of the Run nobody knows stays a plain row.
    expect(win.state.runs).toEqual([
      { host: "local", run: "cr-old", number: 12, title: "An old one" },
      { host: "local", run: "cr-a9eff6b38133455a", number: 1, title: "Export as CSV" },
    ]);
    expect(win.state.sessions).toHaveLength(3);
    await settle(win);
    expect(asked("coderun.list")).toBe(1);
    expect(asked("coderun.show")).toBe(2);
  });

  it("asks again when the host did not answer, and nothing without a Run", async () => {
    let win = await openWindow(local());
    expect(asked("coderun.list")).toBe(0);
    expect(win.state.runNumbers).toBeUndefined();
    sessions.set(1, session(1, { run: "cr-1" }));
    win = await openWindow(local());
    expect(win.state.runNumbers).toBeUndefined();
    answers["coderun.list"] = () => ({ runs: [{ id: "cr-1", number: 3 }] });
    await settle(win);
    expect(win.state.runNumbers).toEqual({ "cr-1": 3 });
  });

  it("is read from desktop for a Run of desktop", async () => {
    desktop.on = true;
    desktop.rows = [
      {
        host: "desktop",
        session: session(9, { workspace: "dw1", host: "desktop", run: "cr-far" }),
        pending: 0,
        group: "running",
      },
    ];
    desktop.answers["coderun.list"] = () => ({
      runs: [{ id: "cr-far", number: 4, title: "Run far away" }],
    });
    const win = await openWindow(null);
    await settle(win);
    expect(win.state.runs).toEqual([
      { host: "desktop", run: "cr-far", number: 4, title: "Run far away" },
    ]);
  });
});

describe("APPROVAL RULES (section 8.4)", () => {
  const [R1, R2, R3] = ["1", "2", "3"].map((digit) => `r-${digit.repeat(16)}`) as [
    string,
    string,
    string,
  ];
  const rule = (id: string, commandPrefix: string[]) => ({
    id,
    workspace: "w1",
    agent: "codex",
    toolName: "Bash",
    match: { commandPrefix },
    session: null,
    risk: [],
    created: 1,
    seq: 1,
  });
  it("shows a rule as it was edited or removed at once", async () => {
    let rules = [rule(R1, ["npm", "test"]), rule(R2, ["npm", "ci"])];
    answers["approval.rules"] = () => ({ rules });
    answers["approval.saveRule"] = ({ rule: saved }) => {
      rules = rules.map((item) => (item.id === R1 ? (saved as typeof item) : item));
      return {};
    };
    answers["approval.removeRule"] = ({ rule: id }) => {
      rules = rules.filter((item) => item.id !== id);
      return {};
    };
    const win = await openWindow(null);
    await win.receive({ type: "saveRule", host: "local", rule: rule(R1, ["npm", "run"]) });
    await settle(win);
    expect(win.state.rules.map((item) => item.match)).toEqual([
      { commandPrefix: ["npm", "run"] },
      { commandPrefix: ["npm", "ci"] },
    ]);
    await win.receive({ type: "removeRule", host: "local", rule: R2 });
    await settle(win);
    expect(win.state.rules.map((item) => item.id)).toEqual([R1]);
  });

  it("follows a change made in the side bar or in another window, and keeps them when a read fails", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let rules = [rule(R1, ["npm", "test"])];
    answers["approval.rules"] = () => ({ rules });
    const win = await openWindow(null);
    rules = [];
    await settle(win);
    expect(win.state.rules).toHaveLength(1);
    vi.setSystemTime(Date.now() + 3000);
    await settle(win);
    expect(win.state.rules).toEqual([]);

    rules = [rule(R3, ["npm", "ci"])];
    vi.setSystemTime(Date.now() + 3000);
    await settle(win);
    delete answers["approval.rules"];
    vi.setSystemTime(Date.now() + 3000);
    await settle(win);
    expect(win.state.rules.map((item) => item.id)).toEqual([R3]);
  });
});

describe("the risks of a whole session (section 16.3)", () => {
  const signal = (id: string, event: number | null): RiskSignal => ({
    id,
    kind: "network",
    severity: "warn",
    text: { code: "risk.network.command", args: { command: "curl" }, text: "curl" },
    event,
    approval: null,
    path: null,
    command: "curl",
    at: 1,
  });
  const counts = (count: number): RiskCount[] => [
    { kind: "network", severity: "warn", count, text: signal("r", null).text },
  ];
  /** The newest events of a session of more: the page the window reads, `risk` events as given. */
  const page = (...risks: JournalEvent[]) => [
    ...Array.from({ length: 500 - risks.length }, (_, n) => edit(100 + n, "a.ts")),
    ...risks,
  ];
  const raised = (id: number, of: RiskSignal) =>
    ({
      id,
      seq: id,
      session: 1,
      kind: "risk",
      at: id,
      detail: { kind: "risk", signal: of },
    }) as unknown as JournalEvent;
  const counted = (win: SessionWindow) =>
    Object.fromEntries(
      win.state.sessions.map((row) => [`${row.host} ${row.session.id}`, row.session.risks]),
    );

  it("K12 come from the host: one whose event is older than the page is still named", async () => {
    const record = session(1, { risks: counts(1) });
    sessions.set(1, record);
    answers["journal.session"] = () =>
      detail(record, { events: page(), signals: [signal("r-first", 2)] });
    const win = await openWindow(local());
    expect(win.state.selected!.events).toHaveLength(500);
    expect(win.state.selected!.risk.map(({ id }) => id)).toEqual(["r-first"]);
    expect(win.state.selected!.session.risks).toEqual(counts(1));
    expect(counted(win)).toEqual({ "local 1": counts(1) });
    // One read of the session, as before.
    expect(new Set(calls.map(([name]) => name))).not.toContain("journal.since");
  });

  it("K12 of an older host are those of the events that are here, and no count says otherwise", async () => {
    answers["journal.session"] = () =>
      detail(session(1), { events: page(raised(700, signal("r-new", 699))) });
    const win = await openWindow(local());
    expect(win.state.selected!.risk.map(({ id }) => id)).toEqual(["r-new"]);
    expect(win.state.selected!.session.risks).toBeUndefined();
    expect(counted(win)).toEqual({ "local 1": undefined });
  });

  it("K12 are on the rows of desktop's sessions, the same before and after one is selected", async () => {
    desktop.on = true;
    const records = [
      session(1, { host: "desktop", risks: counts(2) }),
      session(2, { host: "desktop", risks: counts(1) }),
    ];
    desktop.rows = records.map((record) => ({
      host: "desktop",
      session: record,
      pending: 0,
      group: "running",
    }));
    desktop.answers = {
      "approval.rules": () => ({ rules: [] }),
      "journal.session": () =>
        detail(records[0]!, { signals: [signal("r-1", 5), signal("r-2", 9)] }),
    };
    // Neither is selected.
    const win = await openWindow(local());
    const rows = { "local 1": undefined, "desktop 1": counts(2), "desktop 2": counts(1) };
    expect(counted(win)).toEqual(rows);
    win.select({ host: "desktop", session: 1 });
    await settle(win);
    expect(win.state.selected!.session.risks).toEqual(counts(2));
    expect(win.state.selected!.risk).toHaveLength(2);
    expect(counted(win)).toEqual(rows);
  });
});
