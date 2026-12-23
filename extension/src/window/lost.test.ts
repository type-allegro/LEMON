// What the person typed is never lost (docs/extension.md section 6.5, G8-GAPSCAN-1 S1 and S2): a
// task or message its host did not take comes back with the reason, and a message for a turn in the
// agent's own window waits in a queue that survives a reload and goes when the turn ends, whichever
// session is selected.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostError } from "../client";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import { RemoteError } from "../remote/link";
import type { Session } from "../shared/journal";
import type { Language, Messages } from "../shared/l10n";
import type { OutboxItem } from "../shared/messages";
import { SessionWindow } from "./index";

const ui = vi.hoisted(() => ({ error: [] as string[], warning: [] as string[] }));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    window: {
      ...actual.window,
      showErrorMessage: async (text: string) => void ui.error.push(text),
      showWarningMessage: async (text: string) => void ui.warning.push(text),
      showInformationMessage: async () => undefined,
    },
    workspace: {
      onDidChangeConfiguration: () => ({ dispose() {} }),
      getConfiguration: () => ({ get: () => undefined }),
      textDocuments: [],
      workspaceFolders: undefined,
    },
  };
});

const desktop = vi.hoisted(() => ({
  calls: [] as [string, Record<string, unknown>][],
  rows: [] as unknown[],
  answer: (async () => ({})) as (
    method: string,
    params: Record<string, unknown>,
  ) => Promise<unknown>,
  link: { state: "connected", reconciled: null, uncertain: null } as Record<string, unknown>,
  confirms: true,
}));

vi.mock("../remote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../remote")>();
  const workspace = { id: "dw1", root: "/home/synthetic/shop", name: "shop", seq: 4 };
  const remote = {
    id: "desktop",
    fingerprint: "3F2A-9C11-77D0-1B4E",
    link: desktop.link,
    client: () => ({
      call: async (method: string, params: Record<string, unknown>) => {
        desktop.calls.push([method, params]);
        if (/^(journal|flow|approval|usage)\./.test(method))
          throw new Error("no reads in this test");
        return desktop.answer(method, params);
      },
    }),
    workspaces: () => [{ host: "desktop", workspace }],
    workspace: (id: string) => (id === workspace.id ? workspace : undefined),
    local: <T extends { host: string }>(record: T) => ({ ...record, host: "desktop" }),
    uncertain: () => null,
    kick() {},
    rows: () => desktop.rows,
    view: () => ({ id: "desktop", label: "desktop", state: desktop.link.state }),
    watch: { lastOf: {} },
  };
  return {
    ...actual,
    activeRemote: () => remote,
    onDidChangeRemote: () => ({ dispose() {} }),
    confirmDesktopStart: async () => desktop.confirms,
  };
});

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

function memento(): vscode.Memento {
  const values = new Map<string, string>();
  return {
    keys: () => [...values.keys()],
    get: <T>(key: string, fallback?: T) =>
      values.has(key) ? (JSON.parse(values.get(key)!) as T) : fallback,
    update: async (key: string, value: unknown) => void values.set(key, JSON.stringify(value)),
  } as vscode.Memento;
}

function session(id: number, over: Partial<Session> = {}): Session {
  return {
    id,
    seq: 10,
    workspace: "w1",
    actor: "claude-code",
    tool: "claude-code",
    title: `Session ${id}`,
    state: "idle",
    control: "driven",
    host: "local",
    started: 1,
    updated: id,
    ended: null,
    now: null,
    process: null,
    usage: null,
    ...over,
  } as unknown as Session;
}
const external = (id: number, state: Session["state"], seq = 10) =>
  session(id, { control: "observed", state, seq });

let root = "";
let kept = memento();
let sessions = new Map<number, Session>();
let calls: [string, Record<string, unknown>][] = [];
let answer: (method: string, params: Record<string, unknown>) => Promise<unknown>;

const WRITES = /^(session\.(send|start)|coderun\.start)$/;
const writes = () => calls.filter(([method]) => WRITES.test(method));

function fakeLemon(): Lemon {
  const workspace = { id: "w1", root, name: "shop", seq: 9 };
  const state = {
    id: "w1",
    workspace,
    folder: { path: root, name: "shop" },
    after: 0,
    events: [],
    sessions,
    episodeList: () => [],
  };
  return {
    context: {
      extensionUri: vscode.Uri.file("/ext"),
      extensionPath: "/ext",
      globalState: memento(),
      workspaceState: kept,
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
        call: async (method: string, params: Record<string, unknown>) => {
          calls.push([method, params]);
          if (!WRITES.test(method)) throw new HostError("invalid", "no reads in this test", true);
          return answer(method, params);
        },
        onState: () => undefined,
      },
      stateList: () => [state],
      stateByWorkspace: (id: string) => (id === "w1" ? state : undefined),
      onDidChange: () => ({ dispose() {} }),
      pollNow: () => undefined,
      latency: { rendered: () => undefined },
    },
  } as unknown as Lemon;
}

const open: SessionWindow[] = [];
/** An open, ready window over the kept workspace state: a second one is the window after a reload. */
async function openWindow(selected: number | null = 1) {
  const win = new SessionWindow(fakeLemon());
  open.push(win);
  const inner = win as unknown as { panel: unknown; ready: boolean };
  inner.panel = { visible: true, webview: { postMessage: async () => true }, dispose() {} };
  inner.ready = true;
  if (selected !== null) win.select({ host: "local", session: selected });
  await win.refresh();
  return win;
}

const outbox = (win: SessionWindow) =>
  (win.state.composer.outbox ?? []).map(({ id, session: of, state, text, reason }: OutboxItem) => ({
    id,
    session: of,
    state,
    text,
    reason,
  }));
const settle = async (win: SessionWindow) => {
  for (let turn = 0; turn < 3; turn++) {
    await win.refresh();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await win.refresh();
};

const start = {
  type: "start",
  host: "local",
  workspace: "w1",
  tool: "codex",
  mode: "direct",
  prompt: "Add a test",
  tools: { edit: "allow", bash: "ask", web: "ask" },
  request: "r-start",
};
const send = (text: string, of = 1, request = `r-${text}`, host = "local") => ({
  type: "send",
  host,
  session: of,
  text,
  request,
});
const run = {
  type: "newRun",
  host: "local",
  workspace: "w1",
  task: "Accept dd.mm.yyyy dates",
  agents: [{ tool: "codex", extra: "Tests first." }],
  verify: "npm test",
  request: "r-run",
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lemon-lost-"));
  kept = memento();
  sessions = new Map([[1, session(1)]]);
  calls = [];
  answer = async (method) =>
    method === "session.start" ? { session: 1 } : method === "coderun.start" ? { id: "cr-1" } : {};
  ui.error = [];
  ui.warning = [];
  desktop.calls = [];
  desktop.rows = [];
  desktop.answer = async () => ({});
  desktop.confirms = true;
  Object.assign(desktop.link, { state: "connected", reconciled: null, uncertain: null });
});
afterEach(() => {
  for (const win of open.splice(0)) {
    (win as unknown as { panel: unknown }).panel = null;
    win.dispose();
  }
  rmSync(root, { recursive: true, force: true });
});

describe("a text its host did not take (S1)", () => {
  const refuse = (sentence: string) => async () => {
    throw new HostError("invalid", sentence, true);
  };

  it("a refused start comes back with the host's reason, and no notification covers it", async () => {
    // The host's own sentence for a login that ran out (host/src/session/mod.rs login_refusal).
    const signedOut =
      "Claude Code is not signed in. Run claude in a terminal and sign in, then start again.";
    answer = refuse(signedOut);
    const win = await openWindow();
    await win.receive(start);
    await settle(win);
    expect(outbox(win)).toEqual([
      {
        id: "r-start",
        session: null,
        state: "returned",
        text: "Add a test",
        reason: signedOut,
      },
    ]);
    expect(win.state.composer.accepted ?? []).toEqual([]);
    expect(ui.error).toEqual([]);
    expect(ui.warning).toEqual([]);
    // The page has it again.
    await win.receive({ type: "outbox", action: "restored", id: "r-start" });
    await settle(win);
    expect(outbox(win)).toEqual([]);
  });

  it("a refused message comes back for its session; an accepted one is named accepted", async () => {
    const win = await openWindow();
    await win.receive(send("Go on"));
    await settle(win);
    expect(win.state.composer.accepted).toEqual(["r-Go on"]);
    expect(outbox(win)).toEqual([]);

    answer = refuse("The session is stopping.");
    await win.receive(send("And the docs"));
    await settle(win);
    expect(outbox(win)).toEqual([
      {
        id: "r-And the docs",
        session: 1,
        state: "returned",
        text: "And the docs",
        reason: "The session is stopping.",
      },
    ]);
  });

  it("a message the agent never confirmed is not put back: it stands in the timeline", async () => {
    const said = "Codex did not confirm the message, so it may or may not have it.";
    const code = "session.refused.unanswered";
    answer = async () => {
      throw new HostError("invalid", said, true, code);
    };
    const win = await openWindow();
    await win.receive(send("Go on"));
    await settle(win);
    expect(outbox(win)).toEqual([]);
    expect(win.state.composer.accepted).toEqual(["r-Go on"]);
    // The session is on screen, and its timeline says it.
    expect(ui.warning).toEqual([]);
    // A task has no session on screen: it comes back with the reason.
    await win.receive(start);
    await settle(win);
    expect(outbox(win)).toMatchObject([{ id: "r-start", state: "returned", reason: said }]);

    desktop.rows = [
      {
        host: "desktop",
        session: session(1, { workspace: "dw1", host: "desktop", title: "**Far**" }),
        pending: 0,
        group: "running",
      },
    ];
    desktop.answer = async () => {
      throw new RemoteError("invalid", said, { coded: { code, args: {}, text: said } }, true);
    };
    await settle(win);
    await win.receive(send("And the docs", 1, "far", "desktop"));
    await settle(win);
    expect(outbox(win).map((item) => item.id)).toEqual(["r-start"]);
    // Its session is not the one on screen.
    expect(ui.warning).toEqual([`"Far": ${said}`]);
  });

  it("a refused start says so in a notification while the map page covers the composer", async () => {
    answer = refuse("The agent did not start.");
    const win = await openWindow();
    const page = vi.spyOn(win.mapPage, "view", "get").mockReturnValue({} as never);
    await win.receive(start);
    await win.receive(send("Go on"));
    await settle(win);
    expect(ui.warning).toEqual([
      "The task did not start: The agent did not start.",
      'Not sent to "Session 1": The agent did not start.',
    ]);
    expect(outbox(win).map((item) => item.state)).toEqual(["returned", "returned"]);
    // Back at a session the composer says it, whichever session that is.
    page.mockReturnValue(null);
    await win.receive({ ...start, request: "again" });
    await settle(win);
    expect(ui.warning).toHaveLength(2);
  });

  it("a refused isolated run comes back with the reason, also when desktop refused it", async () => {
    answer = refuse("This folder has no Git repository.");
    const win = await openWindow();
    await win.receive(run);
    await settle(win);
    expect(outbox(win)).toEqual([
      {
        id: "r-run",
        session: null,
        state: "returned",
        text: "Accept dd.mm.yyyy dates",
        reason: "This folder has no Git repository.",
      },
    ]);
    expect(ui.error).toEqual([]);

    desktop.answer = async () => {
      throw new RemoteError("invalid", "The branch has no commit.", {}, true);
    };
    await win.receive({ ...run, host: "desktop", workspace: "dw1", request: "r-far" });
    await settle(win);
    expect(outbox(win)[1]).toMatchObject({ id: "r-far", reason: "The branch has no commit." });
  });

  it("a connection to this computer's host that drops gives the text back and says it may have arrived", async () => {
    answer = async () => {
      throw new HostError("internal", "The LEMON host connection closed.");
    };
    const win = await openWindow();
    await win.receive(start);
    await win.receive(send("Go on"));
    await settle(win);
    expect(outbox(win).map((item) => item.state)).toEqual(["returned", "returned"]);
    for (const item of outbox(win)) expect(item.reason).toMatch(/did not answer.*may not have/);
  });

  it("a start or message with no session, folder or host to go to comes back too", async () => {
    const win = await openWindow();
    await win.receive({ ...start, workspace: "gone", request: "a" });
    await win.receive({ ...run, workspace: "gone", request: "b" });
    await win.receive(send("Hi", 99, "c"));
    (win as unknown as { lemon: { service: { client: unknown } } }).lemon.service.client = null;
    await win.receive({ ...start, request: "d" });
    await settle(win);
    expect(outbox(win).map((item) => [item.id, item.state])).toEqual([
      ["a", "returned"],
      ["b", "returned"],
      ["c", "returned"],
      ["d", "returned"],
    ]);
    expect(outbox(win).every((item) => item.reason)).toBe(true);
    expect(writes()).toEqual([]);
  });

  it("a start on desktop the person did not confirm comes back without a reason", async () => {
    desktop.confirms = false;
    const win = await openWindow();
    await win.receive({ ...start, host: "desktop", workspace: "dw1" });
    await settle(win);
    expect(outbox(win)).toMatchObject([{ id: "r-start", state: "returned", reason: null }]);
  });

  describe("over a link to desktop that drops", () => {
    const dropped = (key: string | null) => async (method: string) => {
      desktop.link.state = "lost";
      if (key) desktop.link.uncertain = { key, method, params: { task: run.task } };
      throw new RemoteError("away", "The connection to desktop dropped.", {
        ...(key ? { uncertain: { method, key } } : {}),
      });
    };
    beforeEach(() => {
      desktop.rows = [
        {
          host: "desktop",
          session: session(1, { workspace: "dw1", host: "desktop", title: "Far" }),
          pending: 0,
          group: "running",
        },
      ];
    });

    it("a text that never left comes back", async () => {
      desktop.answer = dropped(null);
      const win = await openWindow();
      await win.receive(send("Go on", 1, "far", "desktop"));
      await settle(win);
      expect(outbox(win)).toMatchObject([
        { id: "far", state: "returned", reason: "desktop did not answer, so this was not sent." },
      ]);
    });

    it.each([
      ["a start", { ...start, host: "desktop", workspace: "dw1" }, "r-start"],
      ["a message", send("Go on", 1, "far", "desktop"), "far"],
      ["an isolated run", { ...run, host: "desktop", workspace: "dw1" }, "r-run"],
    ])("%s that had left stays held until desktop answers it", async (_, message, id) => {
      desktop.answer = dropped("key-1");
      const win = await openWindow();
      await win.receive(message);
      await settle(win);
      expect(outbox(win)).toMatchObject([{ id, state: "sending" }]);
      expect(outbox(win)[0]!.reason).toMatch(/once more when desktop is back/);

      // Back, and desktop refuses the write the link sent again.
      Object.assign(desktop.link, {
        state: "connected",
        uncertain: null,
        reconciled: { key: "key-1", outcome: "refused", reason: "The session is stopping." },
      });
      await settle(win);
      expect(outbox(win)).toMatchObject([
        { id, state: "returned", reason: "The session is stopping." },
      ]);
    });

    /** A Start on desktop whose link dropped before its answer came. */
    const startOverDrop = async () => {
      desktop.answer = dropped("key-1");
      const win = await openWindow();
      await win.receive({ ...start, host: "desktop", workspace: "dw1" });
      await settle(win);
      expect(win.state.composer.started).toBeUndefined();
      return win;
    };
    const selectionOf = (win: SessionWindow) =>
      (win as unknown as { selection: unknown }).selection;
    const answered = (result: unknown) =>
      Object.assign(desktop.link, {
        state: "connected",
        uncertain: null,
        reconciled: { key: "key-1", outcome: "applied", result, reason: null },
      });

    it.each(["in the same window", "after a reload of the window"])(
      "a start desktop took %s names its session and shows it",
      async (when) => {
        let win = await startOverDrop();
        if (when !== "in the same window") win = await openWindow(null);
        answered({ session: 5 });
        await settle(win);
        expect(outbox(win)).toEqual([]);
        expect(win.state.composer.accepted).toEqual(["r-start"]);
        expect(win.state.composer.started).toEqual([
          { id: "r-start", host: "desktop", session: 5 },
        ]);
        expect(selectionOf(win)).toEqual({ host: "desktop", session: 5 });
        // Once: the person's next choice stays.
        await win.receive({ type: "select", host: "local", session: 1 });
        await settle(win);
        expect(selectionOf(win)).toEqual({ host: "local", session: 1 });
      },
    );

    it("a start desktop took names its session and leaves the one the person chose since", async () => {
      const win = await startOverDrop();
      await win.receive({ type: "select", host: "desktop", session: 1 });
      answered({ session: 5 });
      await settle(win);
      expect(win.state.composer.started).toEqual([{ id: "r-start", host: "desktop", session: 5 }]);
      expect(selectionOf(win)).toEqual({ host: "desktop", session: 1 });
    });

    it("a start whose answer nobody knows any more comes back", async () => {
      await startOverDrop();
      Object.assign(desktop.link, { state: "connected", uncertain: null });
      const win = await openWindow();
      await settle(win);
      expect(outbox(win)).toMatchObject([{ id: "r-start", state: "returned" }]);
      expect(win.state.composer.started).toBeUndefined();
    });

    it("is used up when desktop took it, and comes back when its answer is lost", async () => {
      desktop.answer = dropped("key-1");
      const win = await openWindow();
      await win.receive(send("Go on", 1, "far", "desktop"));
      Object.assign(desktop.link, {
        state: "connected",
        uncertain: null,
        reconciled: { key: "key-1", outcome: "applied", reason: null },
      });
      await settle(win);
      expect(outbox(win)).toEqual([]);
      expect(win.state.composer.accepted).toEqual(["far"]);

      desktop.answer = dropped("key-2");
      await win.receive(send("Once more", 1, "far-2", "desktop"));
      Object.assign(desktop.link, { state: "connected", uncertain: null });
      await settle(win);
      expect(outbox(win)).toMatchObject([{ id: "far-2", state: "returned" }]);
      expect(outbox(win)[0]!.reason).toMatch(/answer is lost/);

      // Sent again by the link, and the agent never confirmed it: desktop's timeline has it.
      desktop.answer = dropped("key-3");
      await win.receive(send("And the docs", 1, "far-3", "desktop"));
      Object.assign(desktop.link, {
        state: "connected",
        uncertain: null,
        reconciled: {
          key: "key-3",
          outcome: "refused",
          reason: "Codex did not confirm the message.",
          code: "session.refused.unanswered",
        },
      });
      await settle(win);
      expect(outbox(win).map((item) => item.id)).toEqual(["far-2"]);
    });
  });
});

describe("Continue in LEMON when this turn ends (S2)", () => {
  beforeEach(() => {
    sessions = new Map([
      [1, external(1, "running")],
      [2, external(2, "running")],
      [3, session(3)],
    ]);
  });
  const texts = () =>
    writes().map(([method, params]) => [method, params.session, params.text] as unknown[]);

  it("keeps every message, in order, for each session", async () => {
    const win = await openWindow();
    await win.receive(send("first"));
    await win.receive(send("second"));
    await win.receive(send("other", 2));
    await settle(win);
    expect(outbox(win)).toEqual([
      { id: "r-first", session: 1, state: "waiting", text: "first", reason: null },
      { id: "r-second", session: 1, state: "waiting", text: "second", reason: null },
      { id: "r-other", session: 2, state: "waiting", text: "other", reason: null },
    ]);
    expect(texts()).toEqual([]);
  });

  it("sends when the turn ends while another session is selected, one message a turn", async () => {
    const win = await openWindow();
    await win.receive(send("first"));
    await win.receive(send("second"));
    win.select({ host: "local", session: 3 });
    await settle(win);
    sessions.set(1, external(1, "idle", 11));
    await settle(win);
    expect(texts()).toEqual([["session.send", 1, "first"]]);
    expect(outbox(win).map((item) => item.text)).toEqual(["second"]);

    // LEMON runs the turn that message started; the next message waits for its end.
    sessions.set(1, session(1, { state: "running", seq: 12 }));
    await settle(win);
    expect(texts()).toHaveLength(1);
    sessions.set(1, session(1, { state: "idle", seq: 13 }));
    await settle(win);
    expect(texts()).toEqual([
      ["session.send", 1, "first"],
      ["session.send", 1, "second"],
    ]);
    expect(outbox(win)).toEqual([]);
  });

  it("survives a reload of the window", async () => {
    const before = await openWindow();
    await before.receive(send("first"));
    await before.receive(send("second"));
    const after = await openWindow(3);
    expect(outbox(after).map((item) => [item.text, item.state])).toEqual([
      ["first", "waiting"],
      ["second", "waiting"],
    ]);
    (before as unknown as { panel: unknown }).panel = null;
    before.dispose();
    sessions.set(1, external(1, "ended", 11));
    await settle(after);
    expect(texts()).toEqual([["session.send", 1, "first"]]);
  });

  it("gives a message back to the composer when the person takes it back", async () => {
    const win = await openWindow();
    await win.receive(send("first"));
    await win.receive({ type: "outbox", action: "takeBack", id: "r-first" });
    await settle(win);
    expect(outbox(win)).toMatchObject([{ id: "r-first", state: "returned", reason: null }]);
    sessions.set(1, external(1, "idle", 11));
    await settle(win);
    expect(texts()).toEqual([]);
  });

  it("keeps a message its host refuses, says why, and sends it when the person tries again", async () => {
    answer = async () => {
      throw new HostError("invalid", "Claude Code is not signed in.", true);
    };
    const win = await openWindow();
    await win.receive(send("first"));
    await win.receive(send("second"));
    win.select({ host: "local", session: 3 });
    sessions.set(1, external(1, "idle", 11));
    await settle(win);
    await settle(win);
    expect(texts()).toHaveLength(1);
    expect(outbox(win)).toMatchObject([
      { text: "first", state: "waiting", reason: "Claude Code is not signed in." },
      { text: "second", state: "waiting", reason: null },
    ]);
    // Another session is on screen: the reason is a notification that names the session.
    expect(ui.warning).toEqual(['Not sent to "Session 1": Claude Code is not signed in.']);

    answer = async () => ({});
    await win.receive({ type: "outbox", action: "tryAgain", id: "r-first" });
    await settle(win);
    expect(texts().slice(1)).toEqual([["session.send", 1, "first"]]);
  });

  it("lets go of a message its agent never confirmed, and the next one waits for its turn", async () => {
    const said = "Claude Code did not confirm the message, so it may or may not have it.";
    answer = async () => {
      throw new HostError("invalid", said, true, "session.refused.unanswered");
    };
    const win = await openWindow();
    await win.receive(send("first"));
    await win.receive(send("second"));
    win.select({ host: "local", session: 3 });
    sessions.set(1, external(1, "idle", 11));
    await settle(win);
    await settle(win);
    expect(texts()).toEqual([["session.send", 1, "first"]]);
    expect(outbox(win)).toMatchObject([{ text: "second", state: "waiting", reason: null }]);
    expect(ui.warning).toEqual([`"Session 1": ${said}`]);

    answer = async () => ({});
    sessions.set(1, external(1, "idle", 12));
    await settle(win);
    expect(texts().slice(1)).toEqual([["session.send", 1, "second"]]);
    expect(outbox(win)).toEqual([]);
  });

  it("tries a message its host did not answer again with the same change ID", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      answer = async () => {
        throw new HostError("internal", "The LEMON host connection closed.");
      };
      const win = await openWindow();
      await win.receive(send("first"));
      sessions.set(1, external(1, "idle", 11));
      await settle(win);
      expect(texts()).toHaveLength(1);
      expect(outbox(win)).toMatchObject([{ state: "waiting", reason: null }]);
      answer = async () => ({});
      vi.setSystemTime(Date.now() + 5000);
      await settle(win);
      const [first, second] = writes();
      expect(second![1].change).toBe(first![1].change);
      expect(outbox(win)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds a message for a desktop session's own turn as well", async () => {
    const far = (state: Session["state"], seq: number) => ({
      host: "desktop",
      session: session(1, { workspace: "dw1", host: "desktop", control: "observed", state, seq }),
      pending: 0,
      group: "running",
    });
    desktop.rows = [far("running", 10)];
    const win = await openWindow(3);
    await win.receive(send("Go on", 1, "far", "desktop"));
    await settle(win);
    expect(outbox(win)).toMatchObject([{ id: "far", state: "waiting" }]);
    desktop.rows = [far("idle", 11)];
    await settle(win);
    expect(desktop.calls.filter(([method]) => method === "session.send")).toMatchObject([
      ["session.send", { session: 1, text: "Go on" }],
    ]);
    expect(outbox(win)).toEqual([]);
  });
});
