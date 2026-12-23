// The status bar items (docs/extension.md section 6.7, W13).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { windowFixture } from "../webview/session/fixture";
import { L10n } from "./l10n";
import { idOf, type Pending } from "./approvals";
import type { Found } from "./risk";
import type { Session } from "./shared/journal";
import type { SessionWindowState } from "./shared/messages";
import type { Approval } from "./shared/session";
import { statusEntries, type StatusNews } from "./statusbar";
import { sessionItem } from "./tree";

// Each file once: `l10n.t` asks for its bundle at every string.
const files = new Map<string, Record<string, any>>();
const read = (name: string) => {
  let content = files.get(name);
  if (!content) {
    content = JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8"));
    files.set(name, content!);
  }
  return content!;
};
const manifest = read("package.json");
const en = read("package.nls.json");
const ko = read("package.nls.ko.json");

/** The English and Korean palette titles of a contributed command. */
function titles(id: string): [string, string] {
  const command = manifest.contributes.commands.find((c: { command: string }) => c.command === id);
  const key = String(command?.title ?? "").replace(/^%|%$/g, "");
  return [en[key], ko[key]];
}

describe("status bar", () => {
  it("opens LEMON from anywhere with ctrl+alt+l, cmd+alt+l on macOS", () => {
    const open = manifest.contributes.keybindings.find(
      (k: { command: string }) => k.command === "lemon.openSessionWindow",
    );
    expect(open).toEqual({
      command: "lemon.openSessionWindow",
      key: "ctrl+alt+l",
      mac: "cmd+alt+l",
    });
    expect(titles("lemon.openSessionWindow")).toEqual(["Open Session Window", "세션 창 열기"]);
  });

  it("W13 shows the five items in order with per-host selection targets", () => {
    const l10n = new L10n({
      displayLanguage: () => "en",
      setting: () => "en",
      bundle: () =>
        Object.assign(
          {},
          ...["common", "statusbar", "tree", "window", "risk"].map((area) =>
            read(`l10n/src/${area}.en.json`),
          ),
        ),
      catalog: () => ({}),
      loaded: () => undefined,
    });
    const state = windowFixture();
    state.hosts.push({ ...state.hosts[0]!, id: "desktop", label: "desktop", state: "lost" });
    state.sessions[1]!.host = "desktop";
    state.selected!.risk[0] = { ...state.selected!.risk[0]!, at: state.now };
    state.selected!.risk = state.selected!.risk.slice(0, 1);
    const entries = statusEntries(state, true, l10n);
    expect(entries.map(({ text }) => text)).toEqual([
      "$(sync~spin) 4 running",
      "$(shield) 1 approval",
      "$(globe) Risk: network",
      "$(eye) Following Claude Code",
      "$(device-desktop) desktop: Reconnecting",
    ]);
    expect(entries.filter((item) => item.warning).map((item) => item.item)).toEqual([
      "approval",
      "desktop",
    ]);
    expect(entries[1]?.command.arguments).toEqual([
      { selection: { host: "local", session: 1 }, focus: "approval" },
    ]);
    expect(entries[4]?.command.arguments).toEqual([{ selection: { host: "desktop", session: 2 } }]);
    // The risk item leads to that signal: the card of a request that waits, else its event.
    const newest = state.selected!.risk[0]!;
    const risk = (requests: Pending[]) =>
      statusEntries(state, true, l10n, requests).find((entry) => entry.item === "risk")?.command
        .arguments;
    const selection = { host: "local", session: 1 };
    expect(risk([])).toEqual([{ selection, target: { request: newest.approval } }]);
    const [approval] = state.selected!.approvals;
    expect(risk([{ kind: "approval", host: "local", approval: approval! } as Pending])).toEqual([
      { selection, focus: { request: newest.approval } },
    ]);

    // One running rule for every count (N4-P2-7): an idle, paused or failed session the list still
    // holds under Running is not counted, nor named in the tooltip; one that waits for you is.
    const counted = windowFixture();
    const rows = counted.sessions.filter((row) => row.session.state === "running");
    rows[1]!.session = { ...rows[1]!.session, state: "idle", process: null, now: null };
    rows[1]!.pending = 0;
    rows[2]!.session = { ...rows[2]!.session, state: "paused" };
    rows[2]!.pending = 0;
    const running = statusEntries(counted, true, l10n).find((entry) => entry.item === "running")!;
    expect(running.text).toBe(`$(sync~spin) ${rows.length - 2} running`);
    expect(running.tooltip).not.toContain(rows[1]!.session.title);
    expect(running.tooltip).not.toContain(rows[2]!.session.title);
    rows[1]!.pending = 1;
    expect(statusEntries(counted, true, l10n).find((entry) => entry.item === "running")?.text).toBe(
      `$(sync~spin) ${rows.length - 1} running`,
    );
    expect(entries.every((entry) => Boolean(entry.tooltip))).toBe(true);
    const selected = state.selected!;
    const pending: Pending[] = [
      { kind: "approval", host: "local", approval: selected.approvals[0]!, title: "Install" },
      {
        kind: "question",
        host: "local",
        asked: selected.approvals[0]!.requested - 1000,
        tool: "codex",
        question: {
          id: "q-2",
          session: 2,
          episode: null,
          question: "Which limit?",
          options: [],
          default: null,
          why: null,
          key: null,
          state: "pending",
          answer: null,
          option: null,
          decision: null,
          seq: 5,
        },
      },
    ];
    const requests = statusEntries(state, true, l10n, pending).filter((e) => e.item === "approval");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.text).toBe("$(shield) 1 approval · $(question) 1 question");
    // One state, one wording (N4-P2-14): the tooltip says what the trees and the session row say.
    // It names what waits, the oldest first (N6-P2-12).
    expect(requests[0]?.tooltip).toBe(
      [
        "Waiting for your answer: Which limit?",
        `Waiting for approval: ${selected.approvals[0]!.detail.command}`,
        "Click to open the oldest request.",
      ].join("\n"),
    );
    expect(
      statusEntries(state, true, l10n, pending.slice(1)).find((e) => e.item === "approval")
        ?.tooltip,
    ).toBe("Waiting for your answer: Which limit?\nClick to open the oldest request.");
    expect(requests[0]?.command.arguments).toEqual([
      { selection: { host: "local", session: 2 }, focus: "approval" },
    ]);
    expect(
      statusEntries(state, true, l10n, pending.slice(1)).find((e) => e.item === "approval")?.text,
    ).toBe("$(question) 1 question");
    // The rows say what waits too, desktop's as well: a request is counted once.
    state.sessions[1]!.pending = 1;
    state.sessions[1]!.session = {
      ...state.sessions[1]!.session,
      now: { ...state.sessions[0]!.session.now!, activity: "approval" },
    };
    const there: Pending[] = [
      ...pending,
      { kind: "approval", host: "desktop", approval: selected.approvals[0]!, title: "Install" },
    ];
    expect(statusEntries(state, true, l10n, there).find((e) => e.item === "approval")?.text).toBe(
      "$(shield) 2 approvals · $(question) 1 question",
    );
    selected.session = { ...selected.session, state: "ended" };
    expect(statusEntries(state, true, l10n).some((e) => e.item === "following")).toBe(false);
    // Nothing runs: LEMON's own item stands in the slot of `4 running` and opens the window.
    expect(statusEntries(windowFixture("empty"), true, l10n)).toMatchObject([
      {
        item: "lemon",
        text: "$(circle-slash) LEMON",
        command: { command: "lemon.openSessionWindow" },
      },
    ]);
    expect(statusEntries(windowFixture("empty"), false, l10n)[0]?.text).toBe(
      "$(warning) LEMON: host not running",
    );
  });
});

describe("the risk item of a dependency change (section 16.1)", () => {
  const l10nIn = (language: "en" | "ko") =>
    new L10n({
      displayLanguage: () => language,
      setting: () => language,
      bundle: () =>
        Object.assign(
          {},
          ...["common", "statusbar", "tree", "window", "risk", "title", "editor"].map((area) =>
            read(`l10n/src/${area}.${language}.json`),
          ),
        ),
      catalog: () => ({}),
      loaded: () => undefined,
    });

  it("names a session without a title by its agent and its newest episode, never by its ID", () => {
    const state = windowFixture();
    const own = state.selected!.risk[0]!;
    state.selected!.risk = [{ ...own, at: state.now }];
    const { id } = state.selected!.session;
    const tooltip = (over: { title: string; number?: number | null }) => {
      const session = { ...state.selected!.session, ...over };
      if (!("number" in over)) delete session.number;
      const named = {
        ...state,
        sessions: state.sessions.map((r) => (r.session.id === id ? { ...r, session } : r)),
        selected: { ...state.selected!, session },
      };
      const l10n = l10nIn("en");
      return String(statusEntries(named, true, l10n).find((e) => e.item === "risk")?.tooltip);
    };
    expect(tooltip({ title: "Add limits", number: 14 })).toMatch(/^Session: Add limits\n/);
    expect(tooltip({ title: "", number: 14 })).toMatch(/^Session: Claude Code #14\n/);
    expect(tooltip({ title: "", number: null })).toMatch(/^Session: Claude Code\n/);
    expect(tooltip({ title: "" })).toMatch(/^Session: Claude Code\n/);
  });

  it("shows the file icon and the kind's words, the files in its tooltip", () => {
    const state = windowFixture();
    const deps = state.selected!.risk.find((signal) => signal.kind === "dependencies")!;
    expect(deps, "the fixture's request changes package.json").toBeTruthy();
    state.selected!.risk = [{ ...deps, at: state.now }];
    const en = statusEntries(state, true, l10nIn("en")).find((e) => e.item === "risk");
    expect(en?.text).toBe("$(file) Risk: dependencies");
    expect(en?.tooltip?.split("\n").slice(0, 2)).toEqual([
      `Session: ${state.selected!.session.title}`,
      "Changes package.json and package-lock.json",
    ]);
    const ko = statusEntries(state, true, l10nIn("ko")).find((e) => e.item === "risk");
    expect(ko?.text).toBe("$(file) 위험: 의존성");
    expect(ko?.tooltip?.split("\n").slice(0, 2)).toEqual([
      `세션: ${state.selected!.session.title}`,
      "package.json과 package-lock.json을 변경합니다",
    ]);
  });
});

describe("the tooltips say which (N6-P2-12)", () => {
  const l10nIn = (language: "en" | "ko") =>
    new L10n({
      displayLanguage: () => language,
      setting: () => language,
      bundle: () =>
        Object.assign(
          {},
          ...["common", "statusbar", "tree", "window", "risk"].map((area) =>
            read(`l10n/src/${area}.${language}.json`),
          ),
        ),
      catalog: () => ({}),
      loaded: () => undefined,
    });
  const RUN = "run-0000000000000001";
  const tooltip = (
    item: string,
    state: SessionWindowState,
    language: "en" | "ko" = "en",
    pending?: Pending[],
    news?: StatusNews,
  ) =>
    statusEntries(state, true, l10nIn(language), pending, news)
      .find((entry) => entry.item === item)
      ?.tooltip?.split("\n");
  /** The fixture with one running session for each `of`, and nothing else. */
  const running = (...of: Partial<Session>[]): SessionWindowState => {
    const state = windowFixture();
    const row = state.sessions.find((r) => r.group === "running")!;
    state.selected = null;
    state.sessions = of.map((over, index) => ({
      host: "local",
      pending: 0,
      group: "running" as const,
      session: {
        ...row.session,
        id: 40 + index,
        state: "running" as const,
        process: null,
        now: null,
        run: null,
        verification: { state: "none" as const, checks: [] },
        ...over,
      },
    }));
    return state;
  };
  const approval = (n: number, over: Partial<Approval> = {}): Pending => ({
    kind: "approval",
    host: "local",
    title: "Run a command",
    approval: {
      ...windowFixture().selected!.approvals[0]!,
      id: `a-000000000000000${n}`,
      session: 40 + n,
      kind: "command",
      title: { code: "approval.title.command", args: {}, text: "Run a command" },
      detail: { command: `npm run step-${n}` },
      requested: 1000 * n,
      ...over,
    } as Approval,
  });

  it("writes the titles of sessions and Runs in plain words", () => {
    const title = "**Fix** the `CSV` import";
    const runs = new Map([[RUN, { number: 7, title }]]);
    const two = running({ run: RUN }, { title });
    expect(tooltip("running", two, "en", undefined, { runs })?.slice(0, 2)).toEqual([
      "Run #7 · Fix the CSV import · Running",
      "Fix the CSV import · Running",
    ]);
  });

  it("writes a Run with its number, and the agent while several of it run", () => {
    const runs = new Map([[RUN, { number: 7, title: "Fix CSV import dates" }]]);
    const one = running({ run: RUN, title: "Parse dates" }, { title: "Tidy up" });
    expect(tooltip("running", one, "en", undefined, { runs })?.slice(0, 2)).toEqual([
      "Run #7 · Fix CSV import dates · Running",
      "Tidy up · Running",
    ]);
    // Until the host tells the number, the row says that it is a Run, as the sidebar does.
    expect(tooltip("running", one)?.[0]).toBe("Run · Parse dates · Running");
    // The window's own state has the number too (G8-DESIGN-8 P2-33).
    const numbered = { ...one, runNumbers: { [RUN]: 7 } };
    expect(tooltip("running", numbered)?.[0]).toBe("Run #7 · Parse dates · Running");
    const two = running({ run: RUN, tool: "claude-code" }, { run: RUN, tool: "codex" });
    expect(tooltip("running", two, "ko", undefined, { runs })?.slice(0, 2)).toEqual([
      "격리 실행 #7 · Fix CSV import dates · Claude Code · 진행 중",
      "격리 실행 #7 · Fix CSV import dates · Codex · 진행 중",
    ]);
  });

  it("has the words of the sidebar and the window for each state", () => {
    const state = running({ title: "Tidy up" });
    const row = state.sessions[0]!;
    row.session.process = { ...windowFixture().sessions[0]!.session.process!, state: "waiting" };
    expect(tooltip("running", state)?.[0]).toBe("Tidy up · Waiting for approval");
    const item = sessionItem(row, l10nIn("en"), state.now);
    expect(String(item.label)).toMatch(/ · Waiting for approval$/);
  });

  it("names the command of each request, the oldest first, and counts the rest", () => {
    const state = running({});
    const many = [1, 2, 3, 4, 5, 6, 7].map((n) => approval(n)).reverse();
    expect(tooltip("approval", state, "en", many)).toEqual([
      ...[1, 2, 3, 4, 5].map((n) => `Waiting for approval: npm run step-${n}`),
      "and 2 more",
      "Click to open the oldest request.",
    ]);
    expect(tooltip("approval", state, "ko", many)?.[0]).toBe("승인 대기 중: npm run step-1");
    expect(tooltip("approval", state, "ko", many)?.[5]).toBe("외 2건");
    // A long command is cut on one line; the card shows all of it.
    const long = approval(1, { detail: { command: `echo ${"x".repeat(200)}\nls` } as never });
    const [line] = tooltip("approval", state, "en", [long])!;
    expect(line!.length).toBeLessThanOrEqual("Waiting for approval: ".length + 80);
    expect(line).toMatch(/…$/);
  });

  it("names the request of a session of desktop: as its host lists it, else from what its row says", () => {
    const now = windowFixture().sessions.find((row) => row.session.now)!.session.now!;
    const state = running({
      now: {
        ...now,
        activity: "approval",
        text: {
          code: "now.approvalRun",
          args: { command: "npm install zod" },
          text: "Waiting for approval to run npm install zod",
        },
      },
    });
    state.sessions[0]!.host = "desktop";
    state.sessions[0]!.pending = 1;
    expect(tooltip("approval", state, "en")?.[0]).toBe(
      "Waiting for approval on desktop: npm install zod",
    );
    expect(tooltip("approval", state, "ko")?.[0]).toBe(
      "데스크톱에서 승인 대기 중: npm install zod",
    );
    // The list holds the requests of every host, so the row does not say this one again.
    const there: Pending[] = [{ ...approval(1), host: "desktop" }];
    expect(tooltip("approval", state, "en", there)).toEqual([
      "Waiting for approval on desktop: npm run step-1",
      "Click to open the oldest request.",
    ]);
  });

  it("names the session of every signal, those of another running session too", () => {
    const state = windowFixture();
    const own = { ...state.selected!.risk[0]!, at: state.now - 1000 };
    state.selected!.risk = [own];
    const known = (id: string, host: string, session: number, at: number): Found => ({
      host,
      workspace: "w1",
      session,
      episode: null,
      seq: 1,
      signal: { ...own, id, at },
    });
    const news: StatusNews = {
      risk: {
        // The selected session's own signal, which the journal tells too, stands once.
        signals: [
          known("r-1", "desktop", 9, state.now),
          known(own.id, "local", state.selected!.session.id, own.at),
        ],
        untold: 0,
        titleOf: (found) => (found.host === "desktop" ? "Fix dates · desktop" : "Add limits"),
      },
    };
    const lines = tooltip("risk", state, "en", undefined, news)!;
    expect(lines.filter((line) => line.startsWith("Session: "))).toEqual([
      "Session: Fix dates · desktop",
      "Session: Add limits",
    ]);
    expect(lines).toContain("2 signals from running sessions in the last hour");
    const entry = statusEntries(state, true, l10nIn("en"), undefined, news).find(
      (e) => e.item === "risk",
    )!;
    // A click opens the session of the newest signal (section 6.7).
    expect(entry.command.arguments).toEqual([
      { selection: { host: "desktop", session: 9 }, target: { request: "fixture" } },
    ]);

    // A request that waits holds its signals itself: they show without the session selected.
    const asking = running({ title: "Install it" });
    const risky = {
      ...own,
      id: "r-9",
      kind: "network" as const,
      approval: idOf(approval(0)),
      at: asking.now - 1000,
    };
    const [request] = [approval(0, { risk: [risky] })];
    const waiting: StatusNews = { risk: { signals: [], untold: 0, titleOf: () => "Install it" } };
    for (const withNews of [waiting, {}]) {
      const item = statusEntries(asking, true, l10nIn("en"), [request!], withNews).find(
        (e) => e.item === "risk",
      )!;
      expect(item.text).toBe("$(globe) Risk: network");
      expect(item.tooltip).toMatch(/^Session: Install it\n/);
      // And its card is where they lead.
      expect(item.command.arguments).toEqual([
        { selection: { host: "local", session: 40 }, focus: { request: idOf(request!) } },
      ]);
    }

    // A session that no longer runs shows none.
    state.selected!.session = {
      ...state.selected!.session,
      state: "idle",
      process: null,
      now: null,
    };
    const row = state.sessions.find((r) => r.session.id === state.selected!.session.id)!;
    row.pending = 0;
    expect(tooltip("risk", state)).toBeUndefined();
  });

  it("counts the signals of desktop's request on this computer's clock, and knows its session", () => {
    const HOUR = 60 * 60 * 1000;
    const state = running({ title: "Install it" });
    state.sessions[0]!.host = "desktop";
    const own = windowFixture().selected!.risk[0]!;
    for (const clockOffsetMs of [-2 * HOUR, 2 * HOUR]) {
      state.hosts = [
        state.hosts[0]!,
        { ...state.hosts[0]!, id: "desktop", label: "desktop", clockOffsetMs },
      ];
      const asked: Found[] = [];
      const news: StatusNews = {
        risk: {
          signals: [],
          untold: 0,
          titleOf: (found) => {
            asked.push(found);
            return "Install it · desktop";
          },
        },
      };
      /** The risk item for a request whose signal came `ago` before now, by desktop's clock. */
      const item = (ago: number) => {
        const at = state.now - ago + clockOffsetMs;
        const signal = { ...own, id: "r-9", kind: "network" as const, at };
        const request = approval(0, { workspace: "w-there", risk: [signal] });
        return statusEntries(
          state,
          true,
          l10nIn("en"),
          [{ ...request, host: "desktop" } as Pending],
          news,
        ).find((e) => e.item === "risk");
      };
      expect(item(1000)?.tooltip).toMatch(/^Session: Install it · desktop\n/);
      expect(asked[0]).toMatchObject({
        host: "desktop",
        workspace: "w-there",
        session: 40,
        signal: { at: state.now - 1000 },
      });
      expect(item(HOUR + 1000)).toBeUndefined();
    }
  });
});
