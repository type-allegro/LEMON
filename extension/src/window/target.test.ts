// Where a link leads in the session window (docs/extension.md section 6.4): the page that holds the
// event is read from the session's host, this computer's or desktop's, the window says while it
// reads it, that the event is gone or that the host does not answer, and what lies between two pages
// is a gap the window names and reads when asked.
import * as vscode from "vscode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostError } from "../client";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import type { Decision, Episode, JournalEvent, Session } from "../shared/journal";
import type { Approval, Question, RiskSignal } from "../shared/session";
import { storedHere } from "../stored";
import { SessionWindow } from "./index";
import type { SessionDetails } from "./journal";
import type { MapTrail } from "./trail";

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

const desktop = vi.hoisted(() => ({
  on: false,
  rows: [] as unknown[],
  link: { state: "connected", reconciled: null, uncertain: null } as Record<string, unknown>,
  news: new Set<(news: object) => void>(),
}));
vi.mock("../remote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../remote")>();
  const remote = {
    id: "desktop",
    link: desktop.link,
    client: () => ({ call: (method: string, params: object) => ask("desktop", method, params) }),
    workspaces: () => [],
    workspace: () => undefined,
    local: <T extends object>(record: T) => ({ ...record, host: "desktop" }),
    uncertain: () => null,
    kick() {},
    rows: () => desktop.rows,
    view: () => ({ id: "desktop", label: "desktop", state: desktop.link.state }),
    watch: { lastOf: { dw1: 5 } },
  };
  return {
    ...actual,
    activeRemote: () => (desktop.on ? remote : null),
    onDidChangeRemote: () => ({ dispose() {} }),
    onRemoteEvents: (listener: (news: object) => void) => {
      desktop.news.add(listener);
      return { dispose: () => desktop.news.delete(listener) };
    },
  };
});

/** The journal both hosts answer from, as `Journal::session` of the host does (read.rs). */
const journal = {
  events: [] as JournalEvent[],
  episodes: [] as Episode[],
  approvals: [] as Approval[],
  questions: [] as Question[],
  decisions: [] as Decision[],
  signals: [] as RiskSignal[],
  seq: 10,
};
/** `before` of each read of the session, by its host. */
const reads: [string, number | undefined][] = [];
/** What a read of a page waits for, or fails with. */
let gate: (() => Promise<void>) | null = null;

async function ask(host: string, method: string, given: object): Promise<unknown> {
  const params = given as Record<string, unknown>;
  if (method === "journal.sessions") return { sessions: [] };
  if (method === "journal.episode")
    return { events: journal.events.filter((event) => event.episode === params.id) };
  if (method !== "journal.session") throw new HostError("invalid", `not here: ${method}`, true);
  for (const name of Object.keys(params))
    if (!["workspace", "id", "before", "limit"].includes(name))
      throw new HostError("invalid", `unknown field ${name}`, true);
  const before = params.before as number | undefined;
  reads.push([host, before]);
  if (before !== undefined) await gate?.();
  const events = journal.events
    .filter((event) => before === undefined || event.id < before)
    .slice(-(params.limit as number));
  const { episodes, approvals, questions, decisions, signals } = journal;
  const detail: SessionDetails = {
    session: session(),
    episodes,
    events,
    decisions,
    steps: [],
    approvals,
    questions,
    signals,
  };
  return structuredClone(detail);
}

const session = (over: object = {}) =>
  ({
    id: 1,
    seq: journal.seq,
    workspace: "w1",
    actor: "codex",
    tool: "codex",
    title: "Long session",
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
  }) as unknown as Session;
const event = (id: number, over: object = {}) =>
  ({
    id,
    seq: id,
    session: 1,
    episode: 1,
    at: id * 1000,
    actor: "codex",
    detail: { kind: "read", path: `src/${id}.ts` },
    ...over,
  }) as unknown as JournalEvent;
const signal = (id: number, over: object = {}) =>
  ({ id: `r${id}`, kind: "secret", severity: "warn", event: id, approval: null, ...over }) as never;

const poke = new vscode.EventEmitter<void>();
function fakeLemon(): Lemon {
  const state = {
    id: "w1",
    workspace: { id: "w1", root: "/tmp/shop", name: "shop", seq: 1 },
    folder: { path: "/tmp/shop", name: "shop" },
    after: 20,
    events: [],
    get sessions() {
      return new Map([[1, session()]]);
    },
    episodeList: () => [],
    tree: "",
  };
  const memento = {
    keys: () => [],
    get: (key: string, fallback?: unknown) => (key === "lemon.firstRun" ? true : fallback),
    update: async () => undefined,
  };
  const call = (method: string, params: object) => ask("local", method, params);
  return {
    context: {
      extensionUri: vscode.Uri.file("/ext"),
      extensionPath: "/ext",
      globalState: memento,
      workspaceState: memento,
    },
    log: { line: () => undefined },
    l10n: new L10n({
      displayLanguage: () => "en",
      setting: () => "en",
      bundle: () => ({
        "window.read.noAnswer": "The LEMON host did not answer.",
        "window.page.away": "desktop does not answer.",
      }),
      catalog: () => ({}),
      loaded: () => undefined,
    }),
    service: {
      status: "connected",
      client: { call, onState: () => undefined },
      flow: { call },
      stateList: () => [state],
      stateByWorkspace: (id: string) => (id === "w1" ? state : undefined),
      onDidChange: poke.event,
      pollNow: () => undefined,
      latency: { rendered: () => undefined },
    },
  } as unknown as Lemon;
}

const open: SessionWindow[] = [];
let lemon: Lemon;
async function openWindow(host: string) {
  lemon = fakeLemon();
  const win = new SessionWindow(lemon);
  open.push(win);
  Object.assign(win as unknown as Record<string, unknown>, {
    panel: { visible: true, reveal() {}, webview: { postMessage: async () => true }, dispose() {} },
    ready: true,
    startChosen: true,
  });
  win.select({ host, session: 1 });
  await settle(win);
  return win;
}
async function settle(win: SessionWindow) {
  for (let turn = 0; turn < 4; turn++) {
    await win.refresh();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
const ids = (win: SessionWindow) => win.state.selected!.events.map(({ id }) => id);
const between = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);

beforeEach(() => {
  reads.length = 0;
  gate = null;
  Object.assign(journal, {
    events: between(1, 1200).map((id) => event(id)),
    episodes: [{ id: 1, session: 1, number: 1, instruction: 1, started: 1 }],
    approvals: [],
    questions: [],
    decisions: [],
    signals: [signal(5)],
    seq: 10,
  });
  desktop.on = false;
  desktop.link.state = "connected";
  desktop.rows = [];
});
afterEach(() => {
  for (const win of open.splice(0)) {
    (win as unknown as { panel: unknown }).panel = null;
    win.dispose();
  }
});

for (const host of ["local", "desktop"])
  describe(`a session of 1200 events on ${host === "local" ? "this computer" : "desktop"}`, () => {
    beforeEach(() => {
      if (host === "local") return;
      desktop.on = true;
      desktop.rows = [
        { host, group: "running", pending: 0, session: session({ workspace: "dw1", host }) },
      ];
    });
    const show = (win: SessionWindow, target: object) =>
      win.receive({ type: "showEvent", host, session: 1, target });

    it("a risk in event 5 leads to its event: the page that holds it is read", async () => {
      const win = await openWindow(host);
      expect(ids(win)).toEqual(between(701, 1200));
      expect(win.state.selected).toMatchObject({ hasEarlier: true, gaps: [] });
      let answer = () => {};
      gate = () => new Promise((resolve) => (answer = resolve));

      await show(win, { event: 5 });
      await settle(win);
      // While it reads, the state says so.
      expect(win.state.selected!.target).toMatchObject({ state: "loading", want: { event: 5 } });
      answer();
      await settle(win);
      expect(win.state.selected!.target).toMatchObject({ state: "here", event: 5 });
      expect(ids(win).slice(0, 5)).toEqual([1, 2, 3, 4, 5]);
      expect(reads.at(-1)![0]).toBe(host);
      expect(reads.filter(([, before]) => before !== undefined)).toHaveLength(1);
      // What is not loaded between the two pages is a gap, and nothing is before the first.
      const loaded = ids(win);
      const last = loaded.filter((id) => id < 701).at(-1)!;
      expect(win.state.selected).toMatchObject({
        hasEarlier: false,
        gaps: [{ after: last, before: 701 }],
      });
      expect(loaded).toEqual([...between(1, last), ...between(701, 1200)]);
    });

    it("a gap is read when asked, from its older side on, until nothing is missing", async () => {
      const win = await openWindow(host);
      await show(win, { event: 5 });
      await settle(win);
      for (let turn = 0; turn < 5 && win.state.selected!.gaps!.length > 0; turn++) {
        const before = ids(win).length;
        const [{ after, before: next }] = win.state.selected!.gaps as [
          { after: number; before: number },
        ];
        await win.receive({ type: "loadGap", host, session: 1, after, before: next });
        await settle(win);
        expect(ids(win).length).toBeGreaterThan(before);
        expect(ids(win)).toContain(after + 1);
      }
      expect(win.state.selected!.gaps).toEqual([]);
      expect(ids(win)).toEqual(between(1, 1200));
    });

    it("an event that is gone is said to be, and what was read of its time stays", async () => {
      journal.events = journal.events.filter(({ id }) => id !== 5);
      const win = await openWindow(host);
      await show(win, { event: 5 });
      await settle(win);
      expect(win.state.selected!.target).toMatchObject({ state: "gone", want: { event: 5 } });
      expect(ids(win)).toContain(4);
      expect(ids(win)).toContain(6);
    });

    it("a host that does not answer is named, and the same link can be followed again", async () => {
      const win = await openWindow(host);
      gate = async () => {
        throw new HostError("internal", "no answer in time");
      };
      await show(win, { event: 5 });
      await settle(win);
      const target = win.state.selected!.target!;
      expect(target).toMatchObject({ state: "failed", want: { event: 5 } });
      expect(target.reason).toMatch(/did not answer|does not answer/);
      gate = null;
      await show(win, { event: 5 });
      await settle(win);
      expect(win.state.selected!.target).toMatchObject({ state: "here", event: 5 });
      expect(win.state.selected!.target!.id).not.toBe(target.id);
    });

    it("the window opened on an event of a session goes to it once the session is read", async () => {
      const win = await openWindow(host);
      win.select(null);
      await settle(win);
      win.open({ selection: { host, session: 1 }, target: { event: 5 } });
      await settle(win);
      expect(win.state.selected!.target).toMatchObject({ state: "here", event: 5 });
      expect(ids(win)).toContain(5);
    });
  });

describe("what a link can name", () => {
  const show = async (win: SessionWindow, target: object) => {
    await win.receive({ type: "showEvent", host: "local", session: 1, target });
    await settle(win);
    return win.state.selected!.target;
  };

  it("an event that is loaded is there without a read", async () => {
    const win = await openWindow("local");
    const count = reads.length;
    expect(await show(win, { event: 900 })).toMatchObject({ state: "here", event: 900 });
    expect(reads).toHaveLength(count);
  });

  it("the request of an old turn leads to its answer", async () => {
    const approval = (phase: string) => ({ kind: "approval", approval: "a-1", phase });
    journal.events[39] = event(40, { detail: approval("requested") });
    journal.events[44] = event(45, { detail: approval("decided") });
    journal.approvals = [{ id: "a-1", state: "approved", risk: [], seq: 44 } as never];
    const win = await openWindow("local");
    expect(await show(win, { request: "a-1" })).toMatchObject({ state: "here", event: 45 });
    expect(ids(win)).toContain(45);
    expect(await show(win, { request: "a-9" })).toMatchObject({ state: "gone" });
  });

  it("a question the person answered leads to the row that says it (section 10.3)", async () => {
    journal.questions = [
      { id: "q-3", state: "answered", episode: 1, decision: 7, seq: 899 } as never,
    ];
    journal.decisions = [{ id: 7, episode: 1, event: 890 } as never];
    const detail = { kind: "approval", approval: "q-3", phase: "decided", question: "Which?" };
    journal.events[899] = event(900, { detail: { ...detail, answer: "Redis" } });
    const win = await openWindow("local");
    expect(await show(win, { request: "q-3" })).toMatchObject({ state: "here", event: 900 });
  });

  it("a question leads to the decision it became, else to its episode", async () => {
    journal.questions = [
      { id: "q-1", state: "answered", episode: 1, decision: 7, seq: 60 } as never,
      { id: "q-2", state: "expired", episode: 1, decision: null, seq: 70 } as never,
    ];
    journal.decisions = [{ id: 7, episode: 1, event: 61 } as never];
    const win = await openWindow("local");
    expect(await show(win, { request: "q-1" })).toMatchObject({ state: "here", event: 61 });
    expect(await show(win, { request: "q-2" })).toMatchObject({ state: "here", event: 1 });
  });

  it("an episode leads to its first event, also one without an instruction", async () => {
    journal.episodes = [
      { id: 1, session: 1, instruction: 1, started: 1 } as never,
      { id: 2, session: 1, instruction: null, started: 300_000 } as never,
      { id: 3, session: 1, instruction: 400, started: 400_000 } as never,
    ];
    journal.events = journal.events.map((item) => ({
      ...item,
      episode: item.id < 300 ? 1 : item.id < 400 ? 2 : 3,
    }));
    const win = await openWindow("local");
    expect(await show(win, { episode: 2 })).toMatchObject({ state: "here", event: 300 });
    expect(ids(win)).toContain(300);
    expect(await show(win, { episode: 1 })).toMatchObject({ state: "here", event: 1 });
    expect(await show(win, { episode: 9 })).toMatchObject({ state: "gone" });
  });

  it("another session has nothing to do with it", async () => {
    const win = await openWindow("local");
    let answer = () => {};
    gate = () => new Promise((resolve) => (answer = resolve));
    await win.receive({ type: "showEvent", host: "local", session: 1, target: { event: 5 } });
    await settle(win);
    win.select(null);
    answer();
    await settle(win);
    win.select({ host: "local", session: 1 });
    await settle(win);
    expect(win.state.selected!.target ?? null).toBeNull();
    expect(ids(win)).toEqual(between(701, 1200));
  });
});

describe("a host that is reached again, a page that is loaded again", () => {
  /** What a new connection of this computer's host is to the window: another client. */
  const reconnect = () => {
    const { client } = lemon.service;
    Object.assign(lemon.service, { client: { ...client } });
  };

  it("reads the session anew: what is not here any more is not said to be", async () => {
    const win = await openWindow("local");
    await win.receive({ type: "showEvent", host: "local", session: 1, target: { event: 5 } });
    await settle(win);
    expect(win.state.selected).toMatchObject({ hasEarlier: false, gaps: [{ before: 701 }] });
    reconnect();
    await settle(win);
    expect(ids(win)).toEqual(between(701, 1200));
    expect(win.state.selected).toMatchObject({ hasEarlier: true, gaps: [] });
    // Nor when the pages between are read: the first ones are still missing.
    await win.receive({ type: "loadEarlier", host: "local", session: 1, before: 701 });
    await settle(win);
    expect(ids(win)).toEqual(between(201, 1200));
    expect(win.state.selected).toMatchObject({ hasEarlier: true });
  });

  it("goes on with a link and a gap that were being read", async () => {
    const win = await openWindow("local");
    await win.receive({ type: "loadEarlier", host: "local", session: 1, before: 701 });
    await settle(win);
    gate = () => new Promise(() => undefined);
    await win.receive({ type: "showEvent", host: "local", session: 1, target: { event: 5 } });
    await settle(win);
    expect(win.state.selected!.target).toMatchObject({ state: "loading" });
    gate = null;
    reconnect();
    await settle(win);
    expect(win.state.selected!.target).toMatchObject({ state: "here", event: 5 });
  });

  it("does not lead a page that starts anew to where the last one was led", async () => {
    const win = await openWindow("local");
    await win.receive({ type: "showEvent", host: "local", session: 1, target: { event: 5 } });
    await settle(win);
    expect(win.state.selected!.target).toMatchObject({ state: "here" });
    await win.receive({ type: "ready" });
    await settle(win);
    expect(win.state.selected!.target).toBeNull();
    expect(ids(win)).toContain(5);
    // One that was found before the page could show it is for that page.
    Object.assign(win as unknown as Record<string, unknown>, { ready: false });
    win.open({ selection: { host: "local", session: 1 }, target: { event: 6 } });
    await settle(win);
    await win.receive({ type: "ready" });
    await settle(win);
    expect(win.state.selected!.target).toMatchObject({ state: "here", event: 6 });
  });
});

describe("a gap no link made (section 6.4)", () => {
  it("more than a page of events between two reads is one, while older pages are loaded", async () => {
    const win = await openWindow("local");
    await win.receive({ type: "loadEarlier", host: "local", session: 1, before: 701 });
    await settle(win);
    expect(ids(win)).toEqual(between(201, 1200));
    journal.events.push(...between(1201, 1900).map((id) => event(id)));
    journal.seq = 11;
    await settle(win);
    expect(win.state.selected!.gaps).toEqual([{ after: 1200, before: 1401 }]);
    await win.receive({ type: "loadGap", host: "local", session: 1, after: 1200, before: 1401 });
    await settle(win);
    expect(win.state.selected!.gaps).toEqual([]);
    expect(ids(win)).toEqual(between(201, 1900));
  });

  it("is none for the maps, which draw the whole hour", async () => {
    const start = Date.now() - 1_200_000;
    journal.events = between(1, 1200).map((id) => event(id, { at: start + id * 1000 }));
    const win = await openWindow("local");
    await win.receive({ type: "showEvent", host: "local", session: 1, target: { event: 5 } });
    await settle(win);
    expect(win.state.selected!.gaps).toHaveLength(1);
    const { trail, detail } = win as unknown as { trail: MapTrail; detail: SessionDetails };
    expect(trail.whole(detail).events.map(({ id }) => id)).toEqual(between(1, 1200));
    expect(ids(win)).not.toContain(600);
  });

  it("is said not to be read when the host does not answer", async () => {
    const win = await openWindow("local");
    await win.receive({ type: "showEvent", host: "local", session: 1, target: { event: 5 } });
    await settle(win);
    const [gap] = win.state.selected!.gaps!;
    gate = async () => {
      throw new HostError("internal", "no answer in time");
    };
    await win.receive({ type: "loadGap", host: "local", session: 1, ...gap! });
    await settle(win);
    expect(win.state.selected!.gaps).toEqual([
      { ...gap, state: "failed", reason: "The LEMON host did not answer." },
    ]);
  });

  it("finds the events of a session whose numbers lie far apart, among those of others", async () => {
    // Every number of the journal is of the whole host: here one in twenty is of this session.
    journal.events = between(1, 1200).map((id) => event(id * 20));
    const win = await openWindow("local");
    await win.receive({ type: "showEvent", host: "local", session: 1, target: { event: 100 } });
    await settle(win);
    let turns = 0;
    while (win.state.selected!.gaps!.length > 0 && turns < 10) {
      const [gap] = win.state.selected!.gaps!;
      await win.receive({ type: "loadGap", host: "local", session: 1, ...gap! });
      await settle(win);
      turns += 1;
    }
    expect(turns).toBeLessThanOrEqual(4);
    expect(ids(win)).toHaveLength(1200);
  });
});

/** What the watch loop of the host brings: the events stored since, each with its newest version. */
function bring(host: string, ...news: JournalEvent[]) {
  if (host === "local") storedHere(news);
  else for (const tell of desktop.news) tell({ host, workspace: "dw1", events: news });
}

for (const host of ["local", "desktop"])
  describe(`an event of ${host === "local" ? "this computer" : "desktop"} that changes after it was read (section 6.4)`, () => {
    beforeEach(() => {
      if (host === "local") return;
      desktop.on = true;
      desktop.rows = [
        { host, group: "running", pending: 0, session: session({ workspace: "dw1", host }) },
      ];
    });
    /** Events 1 to 250 or so and 701 to 1200, with a gap between them. */
    const twoPages = async () => {
      const win = await openWindow(host);
      await win.receive({ type: "showEvent", host, session: 1, target: { event: 5 } });
      await settle(win);
      expect(win.state.selected!.gaps).toHaveLength(1);
      return win;
    };
    const shown = (win: SessionWindow, id: number) =>
      win.state.selected!.events.find((item) => item.id === id);
    const ended = (id: number, seq: number, exit = 1) =>
      event(id, { seq, detail: { kind: "command", command: "npm test", check: "test", exit } });
    const trailOf = (win: SessionWindow) => {
      const { trail, detail } = win as unknown as { trail: MapTrail; detail: SessionDetails };
      return trail.whole(detail).events;
    };

    it("has its new version, older than the newest page too, also in the maps", async () => {
      const win = await twoPages();
      const count = reads.length;
      bring(host, ended(7, 2000));
      await settle(win);
      expect(shown(win, 7)).toMatchObject({ seq: 2000, detail: { exit: 1 } });
      expect(trailOf(win).find(({ id }) => id === 7)).toMatchObject({ seq: 2000 });
      // An older version that comes late changes nothing, and nothing was read for it.
      bring(host, ended(7, 1999, 0));
      await settle(win);
      expect(shown(win, 7)).toMatchObject({ seq: 2000, detail: { exit: 1 } });
      expect(reads).toHaveLength(count);
    });

    it("comes into its place among those that are loaded, and stays out of a gap", async () => {
      journal.events = journal.events.filter(({ id }) => id !== 20 && id !== 600);
      const win = await twoPages();
      const { gaps } = win.state.selected!;
      expect(ids(win)).not.toContain(20);
      const commit = (id: number) =>
        event(id, { seq: 2000 + id, detail: { kind: "commit", sha: "a1", relinked: true } });
      bring(host, commit(20), commit(600), event(21, { seq: 2100, session: 2 }));
      await settle(win);
      expect(ids(win).slice(17, 21)).toEqual([18, 19, 20, 22]);
      expect(ids(win)).not.toContain(600);
      expect(win.state.selected!.gaps).toEqual(gaps);
      // The page that closes the gap has it.
      journal.events = [...journal.events, commit(600)].sort((a, b) => a.id - b.id);
      for (let turn = 0; turn < 5 && win.state.selected!.gaps!.length > 0; turn++) {
        await win.receive({ type: "loadGap", host, session: 1, ...win.state.selected!.gaps![0]! });
        await settle(win);
      }
      expect(ids(win)).toContain(600);
    });

    it("goes when it left the session, from the maps as well", async () => {
      const win = await twoPages();
      bring(host, event(9, { seq: 2000, session: 2 }), event(900, { seq: 2001, session: 2 }));
      await settle(win);
      for (const id of [9, 900]) {
        expect(ids(win)).not.toContain(id);
        expect(trailOf(win).some((item) => item.id === id)).toBe(false);
      }
      expect(win.state.selected!.gaps).toHaveLength(1);
    });

    it("has it also when a page that was read before the change arrives after it", async () => {
      const win = await openWindow(host);
      let answer = () => {};
      gate = () => new Promise((resolve) => (answer = resolve));
      // The page has what the host had when it was asked.
      const asked = win.receive({ type: "loadEarlier", host, session: 1, before: 701 });
      await settle(win);
      bring(host, ended(300, 2000), event(301, { seq: 2001, session: 2 }));
      answer();
      await asked;
      await settle(win);
      expect(shown(win, 300)).toMatchObject({ seq: 2000, detail: { exit: 1 } });
      expect(ids(win)).not.toContain(301);
    });

    it("of another host with the same number is not taken", async () => {
      const win = await twoPages();
      bring(host === "local" ? "desktop" : "local", ended(7, 2000));
      await settle(win);
      expect(shown(win, 7)).toMatchObject({ seq: 7 });
    });
  });

describe("desktop is reached again while its session stays chosen (section 6.4)", () => {
  const row = (seq: number) => ({
    host: "desktop",
    group: "running",
    pending: 0,
    session: session({ workspace: "dw1", host: "desktop", seq }),
  });
  beforeEach(() => {
    desktop.on = true;
    desktop.rows = [row(10)];
  });
  const lose = async (win: SessionWindow) => {
    desktop.link.state = "retrying";
    await settle(win);
  };
  const back = async (win: SessionWindow, last: number) => {
    journal.events.push(...between(1201, last).map((id) => event(id)));
    journal.seq = last;
    desktop.rows = [row(last)];
    desktop.link.state = "connected";
    await settle(win);
    await settle(win);
  };

  it("reads what came meanwhile, more than a page of it too, and keeps what was here", async () => {
    const win = await openWindow("desktop");
    expect(ids(win)).toEqual(between(701, 1200));
    await lose(win);
    expect(ids(win)).toEqual(between(701, 1200));
    await back(win, 2500);
    expect(win.state.selected!.gaps).toEqual([]);
    expect(ids(win)).toEqual(between(701, 2500));
    expect(win.state.selected!.hasEarlier).toBe(true);
  });

  it("leaves the gaps the person left, and those that failed can be asked for again", async () => {
    const win = await openWindow("desktop");
    await win.receive({ type: "showEvent", host: "desktop", session: 1, target: { event: 5 } });
    await settle(win);
    const [gap] = win.state.selected!.gaps!;
    gate = async () => {
      throw new HostError("internal", "no answer in time");
    };
    await win.receive({ type: "loadGap", host: "desktop", session: 1, ...gap! });
    await settle(win);
    expect(win.state.selected!.gaps).toMatchObject([{ state: "failed" }]);
    await lose(win);
    gate = null;
    await back(win, 1900);
    expect(win.state.selected!.gaps).toEqual([{ after: gap!.after, before: gap!.before }]);
    expect(ids(win)).toEqual([...between(1, gap!.after), ...between(701, 1900)]);
  });

  it("goes on with a link that was looked for, also one the lost link let down", async () => {
    for (const lost of [() => new Promise<void>(() => undefined), refuse]) {
      const win = await openWindow("desktop");
      gate = lost;
      await win.receive({ type: "showEvent", host: "desktop", session: 1, target: { event: 5 } });
      await settle(win);
      expect(win.state.selected!.target!.state).not.toBe("here");
      await lose(win);
      gate = null;
      await back(win, 1200);
      expect(win.state.selected!.target).toMatchObject({ state: "here", event: 5 });
    }
  });
  const refuse = async () => {
    throw new HostError("internal", "no answer in time");
  };
});
