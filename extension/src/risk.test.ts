// Risk signals in the editor (docs/extension.md section 16.4, check K7): which signals raise a
// notification, how the second of a kind is counted into the first, the texts in both languages,
// the status bar item of section 6.7, and what `Open session` and `Stop` do.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ui = vi.hoisted(() => ({
  warnings: [] as { message: string; detail?: string; items: string[] }[],
  answer: undefined as string | undefined,
  /** Set while messages stay on screen: each waits for its own answer in `open`. */
  stay: false,
  open: [] as ((answer: string | undefined) => void)[],
  focused: false,
  tabs: [] as unknown[],
  items: [] as {
    id: string;
    text: string;
    tooltip: string;
    command: unknown;
    visible: boolean;
    name: string;
    disposed: boolean;
  }[],
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  class TabInputWebview {
    constructor(readonly viewType: string) {}
  }
  return {
    ...actual,
    TabInputWebview,
    StatusBarAlignment: { Left: 1, Right: 2 },
    window: {
      ...actual.window,
      get state() {
        return { focused: ui.focused };
      },
      tabGroups: {
        get all() {
          return ui.tabs;
        },
      },
      createStatusBarItem: (id: string) => {
        const item = {
          id,
          text: "",
          tooltip: "",
          command: undefined as unknown,
          visible: false,
          name: "",
          disposed: false,
          show() {
            this.visible = true;
          },
          hide() {
            this.visible = false;
          },
          dispose() {
            this.disposed = true;
          },
        };
        ui.items.push(item);
        return item;
      },
      showWarningMessage: async (message: string, ...rest: unknown[]) => {
        const options =
          typeof rest[0] === "object" && rest[0] !== null
            ? (rest.shift() as { detail?: string })
            : {};
        ui.warnings.push({ message, detail: options.detail, items: rest as string[] });
        if (ui.stay) return new Promise<string | undefined>((resolve) => ui.open.push(resolve));
        return ui.answer;
      },
    },
  };
});

import * as vscode from "vscode";
import type { Lemon } from "./extension";
import { L10n } from "./l10n";
import {
  activeRisk,
  Announcer,
  COALESCE_MS,
  type Found,
  KIND_ICON,
  KIND_ORDER,
  LIVE_MS,
  NOTIFY_WINDOW_MS,
  REQUEST_MS,
  Risk,
  STATUS_WINDOW_MS,
  foundOf,
  kindsOf,
  notificationText,
  pickStatus,
  registerRisk,
  riskAfter,
  statusLines,
  statusSentences,
  statusText,
} from "./risk";
import type { RiskSignal } from "./shared/session";
import { StatusBar } from "./statusbar";

const readJson = (path: string) =>
  JSON.parse(readFileSync(join(process.cwd(), path), "utf8")) as Record<string, any>;
const manifest = readJson("extension/package.json");

const readBundle = (language: "en" | "ko") =>
  Object.assign(
    {},
    ...["approval", "common", "risk", "statusbar", "title", "tree", "window"].map((area) =>
      readJson(`extension/l10n/src/${area}.${language}.json`),
    ),
  );
// Read once: `L10n` asks for the bundle with every word.
const bundles = { en: readBundle("en"), ko: readBundle("ko") };

function l10nOf(setting: "en" | "ko"): L10n {
  const bundle = (language: "en" | "ko") => bundles[language];
  const catalog = (language: "en" | "ko") =>
    readJson(`extension/webview/l10n/risk.${language}.json`);
  return new L10n({
    displayLanguage: () => "en",
    setting: () => setting,
    bundle,
    catalog,
    loaded: () => undefined,
  });
}

const T0 = 1_797_000_000_000;

const TEXTS: Record<string, { code: string; args: Record<string, string | number>; text: string }> =
  {
    force: { code: "risk.force.push", args: {}, text: "Force push" },
    network: {
      code: "risk.network.url",
      args: { host: "example.invalid" },
      text: "Contacts example.invalid",
    },
    "outside-write": {
      code: "risk.outsideWrite",
      args: { path: "/tmp/notes.txt" },
      text: "Writes outside the repository: /tmp/notes.txt",
    },
    secret: { code: "risk.secret.read", args: { file: ".env" }, text: "Reads .env" },
    "mass-delete": { code: "risk.massDelete", args: { count: 42 }, text: "Deletes 42 files" },
    dependencies: {
      code: "risk.dependencies.two",
      args: { file: "package.json", other: "package-lock.json" },
      text: "Changes package.json and package-lock.json",
    },
  };

function signal(
  kind: RiskSignal["kind"],
  over: Partial<RiskSignal> & { n?: number } = {},
): RiskSignal {
  const { n = 1, ...rest } = over;
  return {
    id: `r-${kind}-${n}`,
    kind,
    severity:
      kind === "network" || kind === "secret" || kind === "dependencies" ? "warn" : "danger",
    text: TEXTS[kind] as RiskSignal["text"],
    event: n,
    approval: null,
    path: null,
    command: null,
    at: T0,
    ...rest,
  };
}

let seq = 100;
function event(s: RiskSignal, over: Record<string, unknown> = {}) {
  return {
    id: ++seq,
    seq: ++seq,
    workspace: "w1",
    session: 7,
    episode: 3,
    at: s.at,
    actor: "claude-code",
    kind: "risk",
    summary: s.text.text,
    summaryCode: s.text,
    files: [],
    detail: { kind: "risk", signal: s },
    ...over,
  };
}

interface Fake {
  lemon: Lemon;
  state: {
    id: string;
    folder: { path: string };
    events: unknown[];
    sessions: Map<number, Record<string, unknown>>;
    episodes: Map<number, { number: number }>;
  };
  calls: { method: string; params: Record<string, unknown> }[];
  opened: number;
  /** What each `openWindow` call asked for. */
  openedWith: unknown[];
  change: () => void;
}

function fake(language: "en" | "ko" = "en", session: Record<string, unknown> = {}): Fake {
  const state = {
    id: "w1",
    folder: { path: "/work/expense" },
    events: [] as unknown[],
    sessions: new Map<number, Record<string, unknown>>([
      [
        7,
        {
          id: 7,
          actor: "claude-code",
          tool: "claude-code",
          title: "Add monthly budget limits",
          state: "running",
          control: "driven",
          ...session,
        },
      ],
    ]),
    episodes: new Map([[3, { number: 14 }]]),
  };
  const listeners: (() => void)[] = [];
  const calls: Fake["calls"] = [];
  const out: Fake = {
    state,
    calls,
    opened: 0,
    openedWith: [],
    change: () => {
      for (const l of listeners) l();
    },
    lemon: undefined as unknown as Lemon,
  };
  out.lemon = {
    l10n: l10nOf(language),
    log: { line() {} },
    openWindow: (options?: unknown) => {
      out.opened += 1;
      out.openedWith.push(options);
    },
    service: {
      status: "connected",
      stateList: () => [state],
      onDidChange: (l: () => void) => {
        listeners.push(l);
        return { dispose: () => listeners.splice(listeners.indexOf(l), 1) };
      },
      client: {
        call: async (method: string, params: Record<string, unknown>) => {
          calls.push({ method, params });
          return {};
        },
      },
    },
  } as unknown as Lemon;
  return out;
}

/** The status bar and the risk module of a window, as the extension starts them. */
function started(f: Fake) {
  const window = {
    state: { now: Date.now(), hosts: [], sessions: [], selected: null },
    capturing: false,
    onDidChange: () => ({ dispose() {} }),
  };
  const bar = new StatusBar(f.lemon.service, window as never, f.lemon.l10n, null);
  const parts = [bar, ...registerRisk(f.lemon)];
  return {
    window,
    /** Every item of the bar with the ID, in the order they were made. */
    items: () => ui.items.filter((item) => item.id === "lemon.risk"),
    get item() {
      return ui.items.find((item) => item.id === "lemon.risk")!;
    },
    dispose: () => {
      for (const part of parts) part.dispose();
    },
  };
}

/** A text without the word joiners that keep Korean words whole. */
const plain = (text: string | undefined) => text?.replaceAll("\u2060", "");

const flush = async () => {
  await vi.advanceTimersByTimeAsync(COALESCE_MS);
};

beforeEach(() => {
  ui.warnings.length = 0;
  ui.items.length = 0;
  ui.answer = undefined;
  ui.stay = false;
  ui.open.length = 0;
  ui.focused = false;
  ui.tabs = [];
  vi.useFakeTimers();
  vi.setSystemTime(T0 + 1000);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the events of risk", () => {
  it("reads a well formed risk event and nothing else", () => {
    const s = signal("force");
    expect(foundOf(event(s))).toEqual({
      host: "local",
      workspace: "w1",
      session: 7,
      episode: 3,
      seq: expect.any(Number),
      signal: s,
    });
    expect(foundOf({ ...event(s), kind: "edit" })).toBeNull();
    expect(foundOf({ ...event(s), detail: { kind: "risk" } })).toBeNull();
    expect(foundOf(null)).toBeNull();
    expect(foundOf(event({ ...s, kind: "telemetry" as RiskSignal["kind"] }))).toBeNull();
    expect(foundOf(event({ ...s, severity: "info" as RiskSignal["severity"] }))).toBeNull();
    expect(foundOf({ ...event(s), session: "7" })).toBeNull();
  });

  it("lists the risk events after a seq, oldest first, among other events", () => {
    const a = event(signal("force", { n: 1 }));
    const b = { ...event(signal("force", { n: 2 })), kind: "edit" };
    const c = event(signal("secret", { n: 3 }));
    const events = [a, b, c];
    expect(riskAfter(events, 0).map((f) => f.signal.id)).toEqual(["r-force-1", "r-secret-3"]);
    expect(riskAfter(events, a.seq).map((f) => f.signal.id)).toEqual(["r-secret-3"]);
    expect(riskAfter(events, c.seq)).toEqual([]);
  });

  it("has an icon for each kind of section 16.1", () => {
    expect(KIND_ICON).toEqual({
      network: "globe",
      "outside-write": "warning",
      "mass-delete": "error",
      force: "error",
      secret: "key",
      dependencies: "file",
    });
  });
});

describe("Announcer (K7)", () => {
  const found = (s: RiskSignal, session = 7): Found => ({
    host: "local",
    workspace: "w1",
    session,
    episode: 3,
    seq: ++seq,
    signal: s,
  });

  it("raises one notification for each danger and each warn signal of different kinds", () => {
    const announcer = new Announcer();
    expect(announcer.offer(found(signal("force")))).toBe("raise");
    expect(announcer.offer(found(signal("network")))).toBe("raise");
    expect(announcer.offer(found(signal("secret")))).toBe("raise");
    expect(announcer.take().map((a) => a.found.signal.kind)).toEqual([
      "force",
      "network",
      "secret",
    ]);
    expect(announcer.take()).toEqual([]);
  });

  it("counts the second of a kind within 10 minutes into the first", () => {
    const announcer = new Announcer();
    expect(announcer.offer(found(signal("network", { n: 1, at: T0 })))).toBe("raise");
    expect(announcer.offer(found(signal("network", { n: 2, at: T0 + 60_000 })))).toBe("counted");
    expect(announcer.offer(found(signal("network", { n: 3, at: T0 + 120_000 })))).toBe("counted");
    const due = announcer.take();
    expect(due).toHaveLength(1);
    expect(due[0]?.more).toBe(2);
    // After the first was shown, a later signal of the kind adds to its count and raises nothing.
    expect(announcer.offer(found(signal("network", { n: 4, at: T0 + 200_000 })))).toBe("counted");
    expect(announcer.take()).toEqual([]);
    expect(due[0]?.more).toBe(3);
  });

  it("raises again after 10 minutes, and per session and per kind", () => {
    const announcer = new Announcer();
    announcer.offer(found(signal("network", { n: 1, at: T0 })));
    expect(announcer.offer(found(signal("network", { n: 2, at: T0 + NOTIFY_WINDOW_MS })))).toBe(
      "raise",
    );
    expect(announcer.offer(found(signal("network", { n: 3, at: T0 }), 8))).toBe("raise");
    expect(announcer.offer(found(signal("secret", { n: 4, at: T0 })))).toBe("raise");
    expect(announcer.take()).toHaveLength(4);
  });

  it("announces the same signal once", () => {
    const announcer = new Announcer();
    const one = found(signal("force"));
    expect(announcer.offer(one)).toBe("raise");
    expect(announcer.offer(one)).toBe("seen");
    expect(announcer.offer({ ...one, seq: one.seq + 50 })).toBe("seen");
  });

  it("names the newest signal of a burst", () => {
    const announcer = new Announcer();
    announcer.offer(found(signal("network", { n: 1, at: T0 })));
    announcer.offer(found(signal("network", { n: 2, at: T0 + 5000 })));
    const [due] = announcer.take();
    expect(due?.found.signal.id).toBe("r-network-2");
    expect(due?.more).toBe(1);
  });

  it("forgets the open notifications of a session that ended", () => {
    const announcer = new Announcer();
    announcer.offer(found(signal("network", { n: 1, at: T0 })));
    announcer.take();
    announcer.forget("w1", 7);
    expect(announcer.offer(found(signal("network", { n: 2, at: T0 + 1000 })))).toBe("raise");
  });
});

describe("the texts", () => {
  const one = (s: RiskSignal, more = 0): Found & { more: number } => ({
    host: "local",
    workspace: "w1",
    session: 7,
    episode: 3,
    seq: 1,
    signal: s,
    more,
  });

  it("writes `<Tool> #<n>: <text>`, the count and the session", () => {
    const l10n = l10nOf("en");
    const f = one(signal("force"));
    expect(notificationText(l10n, { found: f, more: 0 }, "claude-code", 14, "Add limits")).toEqual({
      message: "Claude Code #14: Force push",
      detail: "Session: Add limits",
    });
    // The one session without a title: by its agent and its newest episode, never by its ID (7).
    const untitled = (number?: number | null) =>
      notificationText(l10n, { found: f, more: 3 }, "codex", 2, "", null, number);
    expect(untitled(5)).toEqual({
      message: "Codex #2: Force push",
      detail: "and 3 more · Session: Codex #5",
    });
    for (const none of [null, undefined])
      expect(untitled(none).detail).toBe("and 3 more · Session: Codex");
    expect(
      notificationText(l10n, { found: f, more: 0 }, "codex", 2, "## Add `limits`").detail,
    ).toBe("Session: Add limits");
    expect(notificationText(l10n, { found: f, more: 0 }, "claude-code", null, "x").message).toBe(
      "Claude Code: Force push",
    );
  });

  it("writes Korean with the particle that follows the word", () => {
    const l10n = l10nOf("ko");
    const read = one(signal("secret", { text: { ...TEXTS.secret!, args: { file: ".env" } } }));
    expect(
      notificationText(l10n, { found: read, more: 1 }, "claude-code", 14, "예산 한도").message,
    ).toBe("Claude Code #14: .env를 읽습니다");
    const pem = one(
      signal("secret", {
        text: { code: "risk.secret.read", args: { file: "server.pem" }, text: "Reads server.pem" },
      }),
    );
    expect(notificationText(l10n, { found: pem, more: 0 }, "codex", 3, "x").message).toBe(
      "Codex #3: server.pem을 읽습니다",
    );
    expect(notificationText(l10n, { found: pem, more: 2 }, "codex", 3, "예산").detail).toBe(
      "외 2건 · 세션: 예산",
    );
  });

  it("writes the status item in both languages", () => {
    const f = one(signal("network"));
    expect(statusText(l10nOf("en"), [f.signal])).toBe("$(globe) Risk: network");
    expect(statusText(l10nOf("ko"), [f.signal])).toBe("$(globe) 위험: 네트워크");
    expect(statusText(l10nOf("en"), [signal("secret")])).toBe("$(key) Risk: secret");
    expect(statusText(l10nOf("en"), [signal("mass-delete")])).toBe("$(error) Risk: mass delete");
    expect(statusLines(l10nOf("en"), [f], () => "Add limits")).toEqual([
      "Session: Add limits",
      "Contacts example.invalid",
    ]);
    expect(statusLines(l10nOf("ko"), [f], () => "예산 한도")[0]).toBe("세션: 예산 한도");
    expect(statusLines(l10nOf("en"), [f, f, f], () => "Add limits")).toContain(
      "3 signals from running sessions in the last hour",
    );
  });

  it("names the session above its signals, each session once (N6-P2-12)", () => {
    const at = (kind: RiskSignal["kind"], session: number, ago: number): Found => ({
      ...one(signal(kind, { n: session * 10 + ago, at: T0 - ago })),
      session,
    });
    const titles: Record<number, string> = { 7: "Add limits", 9: "Fix dates" };
    const lines = statusLines(
      l10nOf("en"),
      [at("network", 7, 0), at("secret", 9, 1), at("dependencies", 7, 2)],
      (found) => titles[found.session]!,
    );
    expect(lines).toEqual([
      "Session: Add limits",
      "Contacts example.invalid",
      "Changes package.json and package-lock.json",
      "Session: Fix dates",
      "Reads .env",
      "3 signals from running sessions in the last hour",
    ]);
  });

  it("says in the status bar how many signals no notification has told (S11)", () => {
    const open = [signal("network")];
    expect(statusText(l10nOf("en"), open, 3)).toBe("$(globe) Risk: network · and 3 more");
    expect(statusText(l10nOf("ko"), open, 3)).toBe("$(globe) 위험: 네트워크 · 외 3건");
    const f = one(signal("network"));
    expect(statusLines(l10nOf("en"), [f], () => "x", 1)).toContain(
      "1 signal after the notification was shown",
    );
    expect(statusLines(l10nOf("ko"), [f], () => "x", 2)).toContain("알림이 뜬 뒤에 온 신호 2개");
  });

  it("names desktop as the host of its session, in both languages (S3)", () => {
    const f = one(signal("force"));
    const text = (language: "en" | "ko", host: string, episode: number | null = 4) =>
      notificationText(l10nOf(language), { found: f, more: 0 }, "codex", episode, "x", host);
    expect(text("en", "desktop").message).toBe("Codex on desktop #4: Force push");
    expect(text("en", "desktop", null).message).toBe("Codex on desktop: Force push");
    expect(text("ko", "desktop").message).toBe("데스크톱의 Codex #4: 강제 푸시");
    expect(text("en", "studio").message).toBe("Codex on studio #4: Force push");
  });

  it("names every kind of the open signals in the order of section 16.1, as the toast does (N5-P2-25)", () => {
    // The newest first, as the item gets them: the icon is the newest signal's, the kinds are the
    // table's order (outside-write, mass-delete, network, secret, force, dependencies), each once.
    const open = [
      signal("dependencies", { n: 1, at: T0 }),
      signal("network", { n: 2, at: T0 - 1 }),
      signal("network", { n: 3, at: T0 - 2 }),
      signal("secret", { n: 4, at: T0 - 3 }),
    ];
    expect(kindsOf(open)).toEqual(["network", "secret", "dependencies"]);
    expect(statusText(l10nOf("en"), open)).toBe("$(file) Risk: network, secret, dependencies");
    expect(statusText(l10nOf("ko"), open)).toBe("$(file) 위험: 네트워크, 비밀 정보, 의존성");
    const all = KIND_ORDER.map((kind, i) => signal(kind, { n: 10 + i, at: T0 - i }));
    expect(statusText(l10nOf("en"), all)).toBe(
      "$(warning) Risk: outside the repo, mass delete, network, secret, force, dependencies",
    );
    // One sentence per kind, the newest of the kind, in the same order.
    const lines = statusSentences(l10nOf("en"), open).split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe("Contacts example.invalid");
    expect(lines[2]).toBe("Changes package.json and package-lock.json");
    // The words are the notification's (`approvals.kind.*`), in both languages.
    for (const language of ["en", "ko"] as const) {
      for (const kind of KIND_ORDER) {
        expect(l10nOf(language).t(`risk.status.kind.${kind}`)).toBe(
          l10nOf(language).t(`approvals.kind.${kind}`),
        );
      }
    }
  });
});

describe("the status item (section 6.7)", () => {
  const found = (s: RiskSignal, session = 7): Found => ({
    host: "local",
    workspace: "w1",
    session,
    episode: 3,
    seq: ++seq,
    signal: s,
  });

  it("picks the newest signal of a running session in the last hour", () => {
    const old = found(signal("force", { n: 1, at: T0 - 5000 }));
    const mid = found(signal("network", { n: 2, at: T0 - 1000 }));
    const stale = found(signal("secret", { n: 3, at: T0 - STATUS_WINDOW_MS - 1 }));
    const idle = found(signal("mass-delete", { n: 4, at: T0 }), 9);
    const running = (f: Found) => f.session === 7;
    expect(pickStatus([old, mid, stale, idle], running, T0)).toEqual({
      found: mid,
      count: 2,
      signals: [mid, old],
    });
    expect(pickStatus([stale, idle], running, T0)).toBeNull();
    expect(pickStatus([], running, T0)).toBeNull();
  });

  it("shows `Risk: network`, and hides when the session is idle or the hour has passed", () => {
    const f = fake();
    f.state.events.push(event(signal("network", { at: T0 })));
    const window = started(f);
    const { item } = window;
    // A click selects the signal's session in the window (section 16.3).
    expect(item.command).toMatchObject({
      command: "lemon.openSessionWindow",
      arguments: [{ selection: { host: "local", session: 7 } }],
    });
    expect(item.visible).toBe(true);
    expect(item.text).toBe("$(globe) Risk: network");
    expect(item.tooltip).toMatch(
      /^Session: Add monthly budget limits\nContacts example\.invalid\nClick to open LEMON/,
    );

    // Another, newer signal: its icon leads, and the item names both kinds (section 16.1's order).
    f.state.events.push(event(signal("secret", { n: 2, at: T0 + 500 })));
    f.change();
    expect(item.text).toBe("$(key) Risk: network, secret");
    expect(item.tooltip).toContain("Contacts example.invalid\n");
    expect(item.tooltip).toContain("2 signals from running sessions in the last hour");

    f.state.sessions.get(7)!.state = "idle";
    f.change();
    expect(item.visible).toBe(false);

    f.state.sessions.get(7)!.state = "running";
    f.change();
    expect(item.visible).toBe(true);
    // The hour passes: the timer of the item hides it.
    vi.setSystemTime(T0 + STATUS_WINDOW_MS + 1000);
    vi.advanceTimersByTime(60_000);
    expect(item.visible).toBe(false);
    window.dispose();
    expect(item.disposed).toBe(true);
  });

  it("is one item: a second one of its ID took it off the bar whenever it hid", () => {
    // VS Code keeps one entry for all items of one ID, so the hidden one of two removes both.
    const f = fake();
    const window = started(f);
    f.change();
    expect(window.items()).toHaveLength(1);
    window.dispose();
  });

  it("follows the language", () => {
    const f = fake("ko");
    f.state.events.push(event(signal("force", { at: T0 })));
    const window = started(f);
    expect(window.item.text).toBe("$(error) 위험: 강제");
    window.dispose();
  });
});

describe("the notifications (K7)", () => {
  it("raises one notification for a danger signal, with Open session and Stop", async () => {
    const f = fake();
    const risk = new Risk(f.lemon, () => Date.now());
    f.state.events.push(event(signal("force", { at: T0 })));
    f.change();
    expect(ui.warnings).toEqual([]);
    await flush();
    expect(ui.warnings).toEqual([
      {
        // VS Code draws the `detail` option of modal messages only: all of it is in the message.
        message: "Claude Code #14: Force push · Session: Add monthly budget limits",
        detail: undefined,
        items: ["Open session", "Stop"],
      },
    ]);
    risk.dispose();
  });

  it("raises a warn signal with Open session only", async () => {
    const f = fake();
    const risk = new Risk(f.lemon, () => Date.now());
    f.state.events.push(event(signal("network", { at: T0 })));
    f.change();
    await flush();
    expect(ui.warnings.map((w) => [w.message, w.items])).toEqual([
      [
        "Claude Code #14: Contacts example.invalid · Session: Add monthly budget limits",
        ["Open session"],
      ],
    ]);
    risk.dispose();
  });

  it("offers no Stop for a session that is not running or that LEMON cannot reach", async () => {
    const idle = fake("en", { state: "idle" });
    const a = new Risk(idle.lemon, () => Date.now());
    idle.state.events.push(event(signal("force", { at: T0 })));
    idle.change();
    await flush();
    expect(ui.warnings[0]?.items).toEqual(["Open session"]);
    a.dispose();

    ui.warnings.length = 0;
    const person = fake("en", { control: null });
    const b = new Risk(person.lemon, () => Date.now());
    person.state.events.push(event(signal("force", { at: T0 })));
    person.change();
    await flush();
    expect(ui.warnings[0]?.items).toEqual(["Open session"]);
    b.dispose();
  });

  it("counts a burst, and later signals of the kind, into the first notification", async () => {
    const f = fake();
    const risk = new Risk(f.lemon, () => Date.now());
    f.state.events.push(
      event(signal("network", { n: 1, at: T0 })),
      event(signal("network", { n: 2, at: T0 + 100 })),
      event(signal("network", { n: 3, at: T0 + 200 })),
    );
    f.change();
    await flush();
    expect(ui.warnings).toHaveLength(1);
    expect(ui.warnings[0]?.message).toBe(
      "Claude Code #14: Contacts example.invalid · and 2 more · Session: Add monthly budget limits",
    );

    vi.setSystemTime(T0 + 5 * 60_000);
    f.state.events.push(event(signal("network", { n: 4, at: Date.now() })));
    f.change();
    await flush();
    expect(ui.warnings).toHaveLength(1);

    // After 10 minutes the kind raises again with what was counted since (the fourth signal), and
    // another kind raises at once.
    vi.setSystemTime(T0 + NOTIFY_WINDOW_MS + 60_000);
    f.state.events.push(
      event(signal("network", { n: 5, at: Date.now() })),
      event(signal("secret", { n: 6, at: Date.now() })),
    );
    f.change();
    await flush();
    const session = "Session: Add monthly budget limits";
    expect(ui.warnings.map((w) => w.message)).toEqual([
      `Claude Code #14: Contacts example.invalid · and 2 more · ${session}`,
      `Claude Code #14: Contacts example.invalid · and 1 more · ${session}`,
      `Claude Code #14: Reads .env · ${session}`,
    ]);
    risk.dispose();
  });

  describe("signals counted while the message is on screen (S11)", () => {
    const network = (n: number, host = "example.invalid") =>
      event(
        signal("network", {
          n,
          at: Date.now(),
          text: { code: "risk.network.url", args: { host }, text: `Contacts ${host}` },
        }),
      );
    /** A window whose first network signal is on screen, and three more that came after it. */
    async function counted(language: "en" | "ko" = "en") {
      const f = fake(language);
      const window = started(f);
      ui.stay = true;
      f.state.events.push(network(1));
      f.change();
      await flush();
      expect(ui.warnings).toHaveLength(1);
      expect(window.item.text).not.toMatch(/more|외/);
      vi.setSystemTime(T0 + 60_000);
      for (const n of [2, 3, 4]) {
        f.state.events.push(network(n, `host-${n}.invalid`));
        f.change();
      }
      await flush();
      // The message cannot change, and no second one of the kind is raised within 10 minutes.
      expect(ui.warnings).toHaveLength(1);
      return { f, window };
    }

    it("stand in the status bar at once, and in a message once the first is closed", async () => {
      const { f, window } = await counted();
      expect(window.item.text).toBe("$(globe) Risk: network · and 3 more");
      expect(window.item.tooltip).toContain("3 signals after the notification was shown");

      ui.open.shift()!(undefined);
      await flush();
      // The newest of them, with the count.
      expect(ui.warnings.slice(1).map((w) => w.message)).toEqual([
        "Claude Code #14: Contacts host-4.invalid · and 3 more · Session: Add monthly budget limits",
      ]);
      expect(window.item.text).toBe("$(globe) Risk: network");

      // Closed with nothing new behind it: no further message.
      ui.open.shift()!(undefined);
      await flush();
      f.change();
      expect(ui.warnings).toHaveLength(2);
      window.dispose();
    });

    it("read the same in Korean", async () => {
      const { window } = await counted("ko");
      expect(window.item.text).toBe("$(globe) 위험: 네트워크 · 외 3건");
      ui.open.shift()!(undefined);
      await flush();
      expect(plain(ui.warnings[1]?.message)).toContain(
        " · 외 3건 · 세션: Add monthly budget limits",
      );
      window.dispose();
    });

    it("are told by the next message of the kind when it replaces the first", async () => {
      const { f, window } = await counted();
      vi.setSystemTime(T0 + NOTIFY_WINDOW_MS + 60_000);
      f.state.events.push(network(5, "host-5.invalid"));
      f.change();
      await flush();
      expect(ui.warnings[1]?.message).toBe(
        "Claude Code #14: Contacts host-5.invalid · and 3 more · Session: Add monthly budget limits",
      );
      expect(window.item.text).toBe("$(globe) Risk: network");
      // The first one, closed after that, has nothing left to tell.
      ui.open.shift()!(undefined);
      await flush();
      expect(ui.warnings).toHaveLength(2);
      window.dispose();
    });

    it("need no message when the person opens the session, or has it in front", async () => {
      const opened = await counted();
      ui.open.shift()!("Open session");
      await flush();
      expect(opened.f.openedWith).toEqual([
        { selection: { host: "local", session: 7 }, target: { event: 1 } },
      ]);
      expect(ui.warnings).toHaveLength(1);
      opened.window.dispose();

      ui.warnings.length = 0;
      ui.open.length = 0;
      vi.setSystemTime(T0 + 1000);
      const { f, window } = await counted();
      ui.focused = true;
      ui.tabs = [
        {
          tabs: [
            {
              isActive: true,
              input: new vscode.TabInputWebview("mainThreadWebview-lemon.session"),
            },
          ],
        },
      ];
      f.change();
      expect(window.item.text).toBe("$(globe) Risk: network");
      ui.open.shift()!(undefined);
      await flush();
      expect(ui.warnings).toHaveLength(1);
      window.dispose();
    });
  });

  it("announces each event once, however often the service tells", async () => {
    const f = fake();
    const risk = new Risk(f.lemon, () => Date.now());
    f.state.events.push(event(signal("force", { at: T0 })));
    for (let i = 0; i < 4; i++) f.change();
    await flush();
    f.change();
    await flush();
    expect(ui.warnings).toHaveLength(1);
    risk.dispose();
  });

  it("leaves a signal of an approval request to the approval card", async () => {
    const f = fake();
    const window = started(f);
    f.state.events.push(event(signal("force", { at: T0, approval: "a-0000000000000001" })));
    f.change();
    await flush();
    expect(ui.warnings).toEqual([]);
    // The status item still shows it.
    expect(window.item.visible).toBe(true);
    window.dispose();
  });

  describe("a call its hook tells of before the agent asks for it (K16)", () => {
    const hook = () => signal("mass-delete", { at: T0, event: null, command: "rm -r src" });
    const asked = { ...hook(), approval: "a-0000000000000001" };

    it("raises nothing once the request names the signal: one event, one notification", async () => {
      const f = fake();
      const window = started(f);
      f.state.events.push(event(hook()));
      f.change();
      await vi.advanceTimersByTimeAsync(COALESCE_MS + 700);
      expect(ui.warnings).toEqual([]);
      // The status item shows it meanwhile.
      expect(window.item.visible).toBe(true);
      f.state.events.push(event(asked));
      f.change();
      await vi.advanceTimersByTimeAsync(REQUEST_MS + COALESCE_MS);
      expect(ui.warnings).toEqual([]);
      window.dispose();
    });

    it("raises nothing when the request comes while the notification is being put together", async () => {
      const f = fake();
      const risk = new Risk(f.lemon, () => Date.now());
      f.state.events.push(event(hook()));
      f.change();
      await vi.advanceTimersByTimeAsync(REQUEST_MS + 1);
      f.state.events.push(event(asked));
      f.change();
      await flush();
      expect(ui.warnings).toEqual([]);
      risk.dispose();
    });

    it("raises its notification when no request comes, once", async () => {
      const f = fake();
      const risk = new Risk(f.lemon, () => Date.now());
      f.state.events.push(event(hook()));
      f.change();
      f.change();
      await vi.advanceTimersByTimeAsync(REQUEST_MS + COALESCE_MS);
      expect(ui.warnings.map((w) => w.message)).toEqual([
        "Claude Code #14: Deletes 42 files · Session: Add monthly budget limits",
      ]);
      f.state.events.push(event({ ...hook(), event: 12 }));
      f.change();
      await flush();
      expect(ui.warnings).toHaveLength(1);
      risk.dispose();
    });

    it("raises its notification when the call has run, once, though the session ends then (K21)", async () => {
      const f = fake();
      const risk = new Risk(f.lemon, () => Date.now());
      f.state.events.push(event(hook()));
      f.change();
      f.state.events.push(event({ ...hook(), event: 12 }));
      f.change();
      f.state.sessions.get(7)!.state = "ended";
      f.change();
      await flush();
      expect(ui.warnings.map((w) => w.message)).toEqual([
        "Claude Code #14: Deletes 42 files · Session: Add monthly budget limits",
      ]);
      await vi.advanceTimersByTimeAsync(REQUEST_MS + COALESCE_MS);
      expect(ui.warnings).toHaveLength(1);
      risk.dispose();
    });

    it("raises its notification when the session ends before the call is told to have run (K21)", async () => {
      const f = fake();
      const risk = new Risk(f.lemon, () => Date.now());
      f.state.events.push(event(hook()));
      f.change();
      f.state.sessions.get(7)!.state = "ended";
      f.change();
      await vi.advanceTimersByTimeAsync(REQUEST_MS + COALESCE_MS);
      expect(ui.warnings).toHaveLength(1);
      risk.dispose();
    });

    it("raises nothing after it is disposed", async () => {
      const f = fake();
      const risk = new Risk(f.lemon, () => Date.now());
      f.state.events.push(event(hook()));
      f.change();
      risk.dispose();
      await vi.advanceTimersByTimeAsync(REQUEST_MS + COALESCE_MS);
      expect(ui.warnings).toEqual([]);
    });
  });

  it("announces what is found after the end of a session: the files a short one deleted (K21)", async () => {
    const f = fake("en", { state: "ended", control: "observed", origin: "hook" });
    const risk = new Risk(f.lemon, () => Date.now());
    f.state.events.push(event(signal("mass-delete", { at: T0 })));
    f.change();
    await flush();
    expect(ui.warnings).toEqual([
      expect.objectContaining({
        message: "Claude Code #14: Deletes 42 files · Session: Add monthly budget limits",
        // Nothing runs that Stop could end.
        items: ["Open session"],
      }),
    ]);
    risk.dispose();
  });

  it("does not announce while the session window is in front, nor history", async () => {
    const f = fake();
    const risk = new Risk(f.lemon, () => Date.now());
    ui.focused = true;
    ui.tabs = [
      {
        tabs: [
          { isActive: true, input: new vscode.TabInputWebview("mainThreadWebview-lemon.session") },
        ],
      },
    ];
    f.state.events.push(event(signal("force", { n: 1, at: T0 })));
    f.change();
    await flush();
    expect(ui.warnings).toEqual([]);

    ui.focused = false;
    ui.tabs = [];
    f.state.events.push(event(signal("force", { n: 2, at: T0 - LIVE_MS - 1 })));
    f.change();
    await flush();
    expect(ui.warnings).toEqual([]);

    // An import brings a session that is over, however new it is.
    Object.assign(f.state.sessions.get(7)!, { state: "ended", origin: "import" });
    f.state.events.push(event(signal("secret", { n: 3, at: T0 })));
    f.change();
    await flush();
    expect(ui.warnings).toEqual([]);
    risk.dispose();
  });

  it("does not announce what was in the events before it started", async () => {
    const f = fake();
    f.state.events.push(event(signal("force", { at: T0 - 10 * 60_000 })));
    const risk = new Risk(f.lemon, () => Date.now());
    f.change();
    await flush();
    expect(ui.warnings).toEqual([]);
    risk.dispose();
  });

  it("opens the session window on Open session, with the signal's session selected", async () => {
    const f = fake();
    const risk = new Risk(f.lemon, () => Date.now());
    ui.answer = "Open session";
    f.state.events.push(event(signal("network", { at: T0 })));
    f.change();
    await flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.opened).toBe(1);
    // Open session selects the session that raised the signal, and leads to its event.
    expect(f.openedWith).toEqual([
      { selection: { host: "local", session: 7 }, target: { event: 1 } },
    ]);
    expect(f.calls).toEqual([]);
    risk.dispose();
  });

  it("interrupts the turn of a driven session on Stop, and stops an observed one", async () => {
    const driven = fake();
    const a = new Risk(driven.lemon, () => Date.now());
    ui.answer = "Stop";
    driven.state.events.push(event(signal("force", { at: T0 })));
    driven.change();
    await flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(driven.calls).toHaveLength(1);
    expect(driven.calls[0]?.method).toBe("session.interrupt");
    expect(driven.calls[0]?.params).toMatchObject({ session: 7 });
    expect(String(driven.calls[0]?.params.change)).not.toBe("");
    expect(driven.opened).toBe(0);
    a.dispose();

    const observed = fake("en", { control: "observed" });
    const b = new Risk(observed.lemon, () => Date.now());
    observed.state.events.push(event(signal("force", { at: T0 })));
    observed.change();
    await flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(observed.calls.map((c) => c.method)).toEqual(["session.stop"]);
    b.dispose();
  });

  it("shows Korean notifications when the language is Korean", async () => {
    const f = fake("ko");
    const risk = new Risk(f.lemon, () => Date.now());
    f.state.events.push(event(signal("force", { at: T0 })));
    f.change();
    await flush();
    expect(plain(ui.warnings[0]?.message)).toBe(
      "Claude Code #14: 강제 푸시 · 세션: Add monthly budget limits",
    );
    expect(ui.warnings[0]?.items).toEqual(["세션 열기", "중지"]);
    risk.dispose();
  });
});

describe("registerRisk", () => {
  it("is the window's risk module until it is disposed, and makes no status item of its own", () => {
    const f = fake();
    const disposables = registerRisk(f.lemon);
    expect(activeRisk()).toBeInstanceOf(Risk);
    expect(ui.items).toHaveLength(0);
    for (const d of disposables) d.dispose();
    expect(activeRisk()).toBeNull();
  });

  it("what package.json holds for risk: risky calls always ask by default, and the colors", () => {
    expect(manifest.contributes.configuration.properties["lemon.risk.alwaysAsk"].default).toBe(
      true,
    );
    const ids = manifest.contributes.colors.map((c: { id: string }) => c.id);
    expect(ids).toEqual(expect.arrayContaining(["lemon.risk", "lemon.inference", "lemon.fact"]));
  });
});

describe("a dependency change (section 16.1)", () => {
  const one = (s: RiskSignal): Found => ({
    host: "local",
    workspace: "w1",
    session: 7,
    episode: 3,
    seq: ++seq,
    signal: s,
  });

  it("is read from its risk event like every kind", () => {
    const s = signal("dependencies");
    expect(foundOf(event(s))?.signal.kind).toBe("dependencies");
  });

  it("writes the status item with the file icon, in both languages", () => {
    const f = one(signal("dependencies"));
    expect(statusText(l10nOf("en"), [f.signal])).toBe("$(file) Risk: dependencies");
    expect(statusText(l10nOf("ko"), [f.signal])).toBe("$(file) 위험: 의존성");
    expect(statusLines(l10nOf("en"), [f], () => "Add limits")).toEqual([
      "Session: Add limits",
      "Changes package.json and package-lock.json",
    ]);
  });

  it("names the files it changes in its notification, with the Korean particles", () => {
    const en = l10nOf("en");
    const ko = l10nOf("ko");
    const two = one(signal("dependencies"));
    expect(notificationText(en, { found: two, more: 0 }, "claude-code", 14, "x").message).toBe(
      "Claude Code #14: Changes package.json and package-lock.json",
    );
    expect(notificationText(ko, { found: two, more: 0 }, "claude-code", 14, "x").message).toBe(
      "Claude Code #14: package.json과 package-lock.json을 변경합니다",
    );
    const edited = one(
      signal("dependencies", {
        text: {
          code: "risk.dependencies.one",
          args: { file: "Cargo.toml" },
          text: "Changes Cargo.toml",
        },
      }),
    );
    expect(notificationText(en, { found: edited, more: 0 }, "codex", 3, "x").message).toBe(
      "Codex #3: Changes Cargo.toml",
    );
    expect(notificationText(ko, { found: edited, more: 0 }, "codex", 3, "x").message).toBe(
      "Codex #3: Cargo.toml을 변경합니다",
    );
    const many = one(
      signal("dependencies", {
        text: {
          code: "risk.dependencies.more",
          args: { file: "Cargo.toml", count: 2 },
          text: "Changes Cargo.toml and 2 more files",
        },
      }),
    );
    expect(notificationText(en, { found: many, more: 0 }, "codex", 3, "x").message).toBe(
      "Codex #3: Changes Cargo.toml and 2 more files",
    );
    expect(notificationText(ko, { found: many, more: 0 }, "codex", 3, "x").message).toBe(
      "Codex #3: Cargo.toml 외 파일 2개를 변경합니다",
    );
  });

  it("is announced once, beside the network signal of the same call (K7)", () => {
    const announcer = new Announcer();
    const net = one(signal("network", { n: 5 }));
    const deps = one(signal("dependencies", { n: 5 }));
    expect(announcer.offer(net)).toBe("raise");
    expect(announcer.offer(deps)).toBe("raise");
    expect(announcer.offer({ ...deps, seq: ++seq })).toBe("seen");
    expect(announcer.take().map((a) => a.found.signal.kind)).toEqual(["network", "dependencies"]);
    // A second change of the manifests within 10 minutes is counted into the open notification.
    expect(announcer.offer(one(signal("dependencies", { n: 6, at: T0 + 60_000 })))).toBe("counted");
  });
});
