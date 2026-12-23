// Risk signals of desktop's sessions on this computer (docs/extension.md section 16.3, S3): the
// events of the remote watch raise the notification a local signal raises, named as desktop's,
// and events that come again after a reconnect are not announced twice. The remote module and its
// watch loop are the real ones; desktop and the link to it are fakes.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JournalEvent, Session, Workspace } from "./shared/journal";
import type { RiskSignal } from "./shared/session";

const ui = vi.hoisted(() => ({
  warnings: [] as { message: string; items: unknown[] }[],
  answer: undefined as string | undefined,
}));
const link = vi.hoisted(() => ({
  state: "connected",
  clockOffsetMs: 0,
  calls: [] as { method: string; params: Record<string, unknown> }[],
  answer: (_method: string, _params: Record<string, any>): unknown => null,
  changes: new Set<() => void>(),
  connects: new Set<() => void>(),
}));

vi.mock("vscode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("vscode")>();
  const item = () => ({ show() {}, hide() {}, dispose() {} });
  return {
    ...actual,
    TabInputWebview: class {},
    StatusBarAlignment: { Left: 1, Right: 2 },
    commands: { ...actual.commands, registerCommand: () => ({ dispose() {} }) },
    workspace: {
      getConfiguration: () => ({ get: (_key: string, fallback: unknown) => fallback }),
    },
    window: {
      ...actual.window,
      state: { focused: false },
      tabGroups: { all: [] },
      createStatusBarItem: item,
      showWarningMessage: async (message: string, ...items: unknown[]) => {
        ui.warnings.push({ message, items });
        return ui.answer;
      },
    },
  };
});

vi.mock("./remote/link", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./remote/link")>();
  class RemoteLink {
    fingerprint = "3F2A-9C11-77D0-1B4E";
    rttMs = 1;
    uncertain = null;
    reconciled = null;
    model = actual.initialModel();
    get state() {
      return link.state;
    }
    get clockOffsetMs() {
      return link.clockOffsetMs;
    }
    idle() {
      return link.state === "connected";
    }
    onChange(listener: () => void) {
      link.changes.add(listener);
      return () => link.changes.delete(listener);
    }
    onConnected(listener: () => void) {
      link.connects.add(listener);
      return () => link.connects.delete(listener);
    }
    start() {}
    dispose() {}
    async call(method: string, params: Record<string, unknown>) {
      if (link.state !== "connected") throw new actual.RemoteError("away", "desktop is lost.");
      link.calls.push({ method, params });
      return link.answer(method, params);
    }
  }
  return { ...actual, RemoteLink };
});

import type { Lemon } from "./extension";
import { L10n } from "./l10n";
import { installedBinary } from "./paths";
import { activeRemote, registerRemote } from "./remote";
import { activeRisk, COALESCE_MS, REQUEST_MS, registerRisk } from "./risk";

const readJson = (path: string) =>
  JSON.parse(readFileSync(join(process.cwd(), path), "utf8")) as Record<string, any>;

function l10nOf(setting: "en" | "ko"): L10n {
  return new L10n({
    displayLanguage: () => "en",
    setting: () => setting,
    bundle: (language) =>
      Object.assign(
        {},
        ...["approval", "common", "risk", "tree", "window"].map((area) =>
          readJson(`extension/l10n/src/${area}.${language}.json`),
        ),
      ),
    catalog: (language) => readJson(`extension/webview/l10n/risk.${language}.json`),
    loaded: () => undefined,
  });
}

/** Desktop's journal, and a clock that can be ahead of this computer's. */
class Desktop {
  seq = 0;
  /** How many records before `after` a page repeats. */
  overlap = 0;
  readonly events: JournalEvent[] = [];
  readonly session = {
    id: 12,
    workspace: "w9",
    actor: "codex",
    tool: "codex",
    title: "Fix CSV import dates",
    state: "running",
    control: "driven",
    process: null,
    now: null,
    seq: 1,
  } as unknown as Session;

  signal(kind: "network" | "force", over: Partial<RiskSignal> = {}): RiskSignal {
    this.seq += 1;
    const signal = {
      id: `r-${this.seq}`,
      kind,
      severity: kind === "force" ? "danger" : "warn",
      text:
        kind === "force"
          ? { code: "risk.force.push", args: {}, text: "Force push" }
          : {
              code: "risk.network.url",
              args: { host: "example.invalid" },
              text: "Contacts example.invalid",
            },
      event: this.seq,
      approval: null,
      path: null,
      command: null,
      at: Date.now() + link.clockOffsetMs,
      ...over,
    } as RiskSignal;
    this.events.push({
      id: this.seq,
      seq: this.seq,
      workspace: "w9",
      session: 12,
      episode: 30,
      at: signal.at,
      actor: "codex",
      kind: "risk",
      summary: signal.text.text,
      files: [],
      detail: { kind: "risk", signal },
    } as unknown as JournalEvent);
    return signal;
  }

  answer(method: string, params: Record<string, any>): unknown {
    switch (method) {
      case "journal.workspaces":
        return {
          workspaces: [{ id: "w9", root: "/work", name: "work", seq: this.seq } as Workspace],
        };
      case "journal.sessions":
        return { sessions: [this.session] };
      case "journal.episodes":
        return { episodes: [{ id: 30, number: 5 }] };
      case "journal.since": {
        const events = this.events.filter((e) => e.seq > params.after - this.overlap);
        return {
          events,
          sessions: [],
          episodes: [],
          decisions: [],
          steps: [],
          approvals: [],
          questions: [],
          runs: [],
          flow: null,
          last: Math.max(params.after, this.seq),
        };
      }
      case "journal.wait": {
        const changed = this.seq > params.after ? ["w9"] : [];
        const answer = { seq: Math.max(params.after, this.seq), changed };
        return changed.length > 0
          ? answer
          : new Promise((resolve) => setTimeout(() => resolve(answer), 200));
      }
      default:
        return {};
    }
  }
}

let root: string;
let desktop: Desktop;
let parts: { dispose(): unknown }[] = [];
const opened: unknown[] = [];

function start(language: "en" | "ko" = "en"): void {
  const memory = new Map<string, unknown>();
  const lemon = {
    l10n: l10nOf(language),
    log: { line() {} },
    context: {
      globalState: {
        get: (key: string, fallback?: unknown) => memory.get(key) ?? fallback,
        update: async (key: string, value: unknown) => void memory.set(key, value),
      },
      workspaceState: {
        get: (key: string, fallback?: unknown) => memory.get(key) ?? fallback,
        update: async (key: string, value: unknown) => void memory.set(key, value),
      },
    },
    openWindow: (options: unknown) => opened.push(options),
    service: {
      root,
      currentRoot: () => root,
      client: null,
      status: "connected",
      stateList: () => [],
      onDidChange: () => ({ dispose() {} }),
    },
  } as unknown as Lemon;
  parts = [...registerRemote(lemon), ...registerRisk(lemon)];
}

/** Time for the watch loop to read, and for the risk module to coalesce and ask desktop. */
const settle = () => vi.advanceTimersByTimeAsync(COALESCE_MS + 3000);
const messages = () => ui.warnings.map((w) => w.message.replaceAll("\u2060", ""));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lemon-risk-"));
  const binary = installedBinary(root, process.platform);
  mkdirSync(dirname(binary), { recursive: true });
  writeFileSync(binary, "");
  mkdirSync(join(root, "hosts"));
  writeFileSync(
    join(root, "hosts", "h-0123456789abcdef.json"),
    JSON.stringify({ name: "desktop", peerKey: "ab".repeat(32) }),
  );
  desktop = new Desktop();
  link.state = "connected";
  link.clockOffsetMs = 0;
  link.calls.length = 0;
  link.answer = (method, params) => desktop.answer(method, params);
  ui.warnings.length = 0;
  ui.answer = undefined;
  opened.length = 0;
  vi.useFakeTimers();
  vi.setSystemTime(1_797_000_000_000);
});
afterEach(() => {
  for (const part of parts.splice(0)) part.dispose();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

describe("a risk signal of a session on desktop (S3)", () => {
  it("raises a notification that names desktop, and stands in the status bar", async () => {
    start();
    await settle();
    expect(activeRemote()?.watch.sessions.get("w9")?.get(12)?.title).toBe("Fix CSV import dates");
    expect(ui.warnings).toEqual([]);
    desktop.signal("network");
    await settle();
    expect(messages()).toEqual([
      "Codex on desktop #5: Contacts example.invalid · Session: Fix CSV import dates",
    ]);
    expect(ui.warnings[0]?.items).toEqual(["Open session"]);
    const news = activeRisk()!.news()!;
    expect(news.status.signals.map((f) => [f.host, f.session, f.signal.kind])).toEqual([
      ["desktop", 12, "network"],
    ]);
    expect(activeRisk()!.titleOf(news.status.found)).toBe("Fix CSV import dates · desktop");
  });

  it("reads the same in Korean", async () => {
    start("ko");
    await settle();
    desktop.signal("force");
    await settle();
    expect(messages()).toEqual(["데스크톱의 Codex #5: 강제 푸시 · 세션: Fix CSV import dates"]);
  });

  it("is announced once when its events come again after a reconnect", async () => {
    start();
    await settle();
    desktop.signal("network");
    await settle();
    expect(ui.warnings).toHaveLength(1);

    link.state = "lost";
    for (const listener of link.changes) listener();
    // What happened while the link was down comes with the records before it, a second time.
    desktop.overlap = 5;
    desktop.signal("force");
    await settle();
    expect(ui.warnings).toHaveLength(1);
    link.state = "connected";
    for (const listener of link.connects) listener();
    await settle();
    expect(messages().slice(1)).toEqual([
      "Codex on desktop #5: Force push · Session: Fix CSV import dates",
    ]);
    // The network signal that came twice is neither announced nor counted again.
    const news = activeRisk()!.news()!;
    expect(news.status.count).toBe(2);
    expect(news.untold).toBe(0);
  });

  it("is announced once when the same signal comes as a new event", async () => {
    start();
    await settle();
    const { id } = desktop.signal("network");
    await settle();
    desktop.signal("network", { id });
    await settle();
    expect(ui.warnings).toHaveLength(1);
    expect(activeRisk()!.news()).toMatchObject({ status: { count: 1 }, untold: 0 });
  });

  it("is announced by the approval once a request takes the hook's signal over (K16)", async () => {
    start();
    await settle();
    const told = desktop.signal("force", { event: null });
    await vi.advanceTimersByTimeAsync(REQUEST_MS / 2);
    // The same signal once more, now with its request.
    desktop.signal("force", { ...told, approval: "a-0000000000000001" });
    await settle();
    expect(messages()).toEqual([]);
    // Without a request it is announced as any other.
    desktop.signal("force", { event: null });
    await settle();
    expect(messages()).toHaveLength(1);
  });

  it("is as old as it is on this computer's clock", async () => {
    // Desktop's clock is a day ahead: its signal of now is still one of now.
    link.clockOffsetMs = 24 * 3_600_000;
    start();
    await settle();
    desktop.signal("network");
    // One of two hours ago is history: neither announced nor shown.
    desktop.signal("force", { at: Date.now() + link.clockOffsetMs - 2 * 3_600_000 });
    await settle();
    expect(messages()).toHaveLength(1);
    expect(
      activeRisk()!
        .news()
        ?.status.signals.map((f) => f.signal.kind),
    ).toEqual(["network"]);
  });

  it("opens desktop's session, and stops it over the link", async () => {
    start();
    await settle();
    ui.answer = "Open session";
    desktop.signal("network");
    await settle();
    expect(opened).toEqual([{ selection: { host: "desktop", session: 12 }, target: { event: 1 } }]);

    ui.answer = "Stop";
    desktop.signal("force");
    await settle();
    expect(ui.warnings[1]?.items).toEqual(["Open session", "Stop"]);
    const stop = link.calls.find((call) => call.method === "session.interrupt");
    expect(stop?.params).toMatchObject({ session: 12 });
  });

  it("is still announced when desktop does not say the number of the episode", async () => {
    const answer = link.answer;
    link.answer = (method, params) => {
      if (method === "journal.episodes") throw new Error("no");
      return answer(method, params);
    };
    start();
    await settle();
    desktop.signal("force");
    await settle();
    expect(messages()).toEqual(["Codex on desktop: Force push · Session: Fix CSV import dates"]);
  });

  it("goes with the pairing", async () => {
    start();
    await settle();
    desktop.signal("network");
    await settle();
    expect(activeRisk()!.news()).not.toBeNull();
    rmSync(join(root, "hosts", "h-0123456789abcdef.json"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(activeRemote()).toBeNull();
    expect(activeRisk()!.news()).toBeNull();
  });
});
