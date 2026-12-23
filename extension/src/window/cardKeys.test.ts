// Alt+A and Alt+D belong to the card the session window shows (docs/extension.md section 8.5): the
// window hands the key to its page while it is the active editor and a request waits on it, and says
// so when it does not; and an answer that was sent is not sent again while the card still shows,
// neither by the same key nor by the other one, on this computer and on desktop.
import * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HostError } from "../client";
import type { Lemon } from "../extension";
import { L10n } from "../l10n";
import type { ToWebview } from "../shared/messages";
import { SessionWindow } from "./index";

type Call = [string, Record<string, unknown>];

const seen = vi.hoisted(() => ({ errors: [] as string[], desktop: [] as unknown[] }));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  return {
    ...actual,
    window: {
      ...actual.window,
      showErrorMessage: async (text: string) => void seen.errors.push(text),
    },
    workspace: {
      onDidChangeConfiguration: () => ({ dispose() {} }),
      getConfiguration: () => ({ get: () => undefined }),
      textDocuments: [],
    },
  };
});

/** The answer of each host to a decision; a test that holds it back answers later. */
const reply = vi.hoisted(() => ({ next: async () => ({}) as unknown }));

vi.mock("../remote", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../remote")>();
  const remote = {
    id: "desktop",
    link: { state: "connected" },
    client: () => ({
      call: async (method: string, params: Record<string, unknown>) => {
        seen.desktop.push([method, params]);
        return reply.next();
      },
    }),
    workspaces: () => [],
    uncertain: () => null,
    kick() {},
    rows: () => [],
    view: () => null,
  };
  return {
    ...actual,
    activeRemote: () => remote,
    onDidChangeRemote: () => ({ dispose() {} }),
  };
});

type Inner = {
  state: { start: unknown; selected: unknown };
  detail: unknown;
  panel: unknown;
  ready: boolean;
  paint: { until: () => Promise<number> };
  update: { poke: () => void };
};

const APPROVAL = { id: "a-0000000000000001", state: "pending" };
const QUESTION = { id: "q-0000000000000001", state: "pending" };

/** A window whose page is loaded and in front, with one session of `host` selected. */
function windowWith(
  host: string,
  { approvals = [], questions = [] }: { approvals?: object[]; questions?: object[] },
) {
  const local: Call[] = [];
  const memento = { keys: () => [], get: (_: string, or?: unknown) => or, update: async () => {} };
  const lemon = {
    context: {
      extensionUri: vscode.Uri.file("/ext"),
      globalState: memento,
      workspaceState: memento,
    },
    log: { line: () => undefined },
    l10n: new L10n({
      displayLanguage: () => "en",
      setting: () => "en",
      bundle: () => ({ "window.error": "{message}" }),
      catalog: () => ({}),
      loaded: () => undefined,
    }),
    service: {
      status: "connected",
      client: {
        call: async (method: string, params: Record<string, unknown>) => {
          local.push([method, params]);
          return reply.next();
        },
      },
      stateList: () => [],
      stateByWorkspace: () => undefined,
      onDidChange: () => ({ dispose() {} }),
      pollNow: () => undefined,
      latency: { rendered: () => undefined },
    },
  } as unknown as Lemon;
  const win = new SessionWindow(lemon);
  const inner = win as unknown as Inner;
  const posted: ToWebview[] = [];
  const panel = {
    active: true,
    visible: true,
    webview: { postMessage: async (message: ToWebview) => posted.push(message) },
    reveal() {},
  };
  inner.panel = panel;
  inner.ready = true;
  // The page's own acknowledgement and the reading of the next state are not this test's.
  inner.paint.until = async () => 1;
  inner.update.poke = () => undefined;
  const session = { id: 7, host, workspace: "w1", tool: "claude-code", seq: 1 };
  const selected = { host, session, approvals, questions };
  inner.state.start = null;
  inner.state.selected = selected;
  inner.detail = selected;
  const keys = () => posted.flatMap((message) => (message.type === "key" ? [message.command] : []));
  return {
    win,
    inner,
    panel,
    keys,
    calls: () => (host === "local" ? local : seen.desktop) as Call[],
  };
}

beforeEach(() => {
  seen.errors = [];
  seen.desktop = [];
  reply.next = async () => ({});
});

describe("the card's keys", () => {
  for (const host of ["local", "desktop"]) {
    it(`go to the page while it shows an approval or a question of ${host}`, async () => {
      const approval = windowWith(host, { approvals: [APPROVAL] });
      expect(await approval.win.cardKey("approve")).toBe(true);
      expect(await approval.win.cardKey("deny")).toBe(true);
      expect(approval.keys()).toEqual(["approve", "deny"]);
      // The page answers, with what the person typed; the window itself decides nothing.
      expect(approval.calls()).toEqual([]);

      const question = windowWith(host, { questions: [QUESTION] });
      expect(await question.win.cardKey("deny")).toBe(true);
      expect(question.keys()).toEqual(["deny"]);
    });
  }

  it("are not the page's without a card, a loaded page or the window in front", async () => {
    const answered = { approvals: [{ ...APPROVAL, state: "approved" }] };
    const none = windowWith("local", {
      ...answered,
      questions: [{ ...QUESTION, state: "expired" }],
    });
    expect(await none.win.cardKey("approve")).toBe(false);

    const start = windowWith("local", {});
    start.inner.state.selected = null;
    expect(await start.win.cardKey("approve")).toBe(false);

    const loading = windowWith("local", { approvals: [APPROVAL] });
    loading.inner.ready = false;
    expect(await loading.win.cardKey("approve")).toBe(false);

    const behind = windowWith("local", { approvals: [APPROVAL] });
    behind.panel.active = false;
    expect(await behind.win.cardKey("deny")).toBe(false);

    const closed = windowWith("local", { approvals: [APPROVAL] });
    closed.inner.panel = undefined;
    expect(await closed.win.cardKey("deny")).toBe(false);
    for (const each of [none, start, loading, behind, closed]) expect(each.keys()).toEqual([]);
  });
});

describe("a second answer to one request", () => {
  for (const host of ["local", "desktop"]) {
    const allow = { type: "approve", host, approval: "a-0000000000000001", decision: "allow" };

    it(`is not sent to ${host} while the first is on its way or shown as answered next`, async () => {
      const { win, inner, calls } = windowWith(host, { approvals: [APPROVAL] });
      let answer = (_: unknown) => {};
      reply.next = () => new Promise((resolve) => (answer = resolve));
      const first = win.receive(allow);
      // A read that began before the answer arrived shows the same card once more.
      inner.detail = { ...(inner.detail as object), approvals: [{ ...APPROVAL }] };
      const again = win.receive(allow);
      await win.receive({ ...allow, decision: "deny", reason: "use date-fns 3" });
      answer({});
      await Promise.all([first, again]);
      // The host answered; the card shows until the next state is read.
      reply.next = async () => ({});
      await win.receive({ ...allow, decision: "deny" });
      expect(calls().map(([method, params]) => [method, params.decision])).toEqual([
        ["approval.decide", "allow"],
      ]);
      expect(seen.errors).toEqual([]);
    });

    it(`goes to ${host} when the first one failed`, async () => {
      const { win, calls } = windowWith(host, { approvals: [APPROVAL] });
      reply.next = async () => {
        throw new HostError("invalid", "The reason is too long.", true);
      };
      await win.receive({ ...allow, decision: "deny", reason: "x" });
      expect(seen.errors).toEqual(["The reason is too long."]);
      reply.next = async () => ({});
      await win.receive({ ...allow, decision: "deny" });
      expect(calls().map(([, params]) => params.reason)).toEqual(["x", undefined]);
    });

    it(`is not sent to ${host} for a question either`, async () => {
      const { win, calls } = windowWith(host, { questions: [QUESTION] });
      await win.receive({ type: "answer", host, question: "q-0000000000000001", option: 0 });
      await win.receive({ type: "answer", host, question: "q-0000000000000001", dismiss: true });
      expect(calls().map(([method, params]) => [method, params.option, params.dismiss])).toEqual([
        ["question.answer", 0, undefined],
      ]);
    });
  }
});
