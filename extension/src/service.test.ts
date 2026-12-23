// The host service of the extension (docs/extension.md sections 2.2, 2.3 and 5): its settings and
// the way events arrive, by journal.wait or by the poll of section 5.1.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const read = (name: string) =>
  JSON.parse(readFileSync(join(process.cwd(), "extension", name), "utf8")) as Record<string, any>;
const manifest = read("package.json");
const ko = read("package.nls.ko.json");

describe("service settings", () => {
  it("contributes the root and the host path per machine, and no poll interval", () => {
    const properties = manifest.contributes.configuration.properties;
    expect(properties["lemon.root"].scope).toBe("machine");
    expect(properties["lemon.hostPath"].scope).toBe("machine");
    expect(properties["lemon.pollMs"]).toBeUndefined();
    expect(ko[String(properties["lemon.root"].description).replace(/^%|%$/g, "")]).toMatch(
      /[\uac00-\ud7a3]/,
    );
  });
});

// --- the service against a scripted host ----------------------------------------------------

const hosts = vi.hoisted(() => ({
  made: [] as {
    label: string;
    askAgain: boolean;
    calls: { method: string; params: any }[];
    closed: boolean;
  }[],
  handler: null as null | ((label: string, method: string, params: any) => Promise<unknown>),
  /** What the service logged last: the prefix of a client's lines names its connection. */
  line: "",
}));

vi.mock("./client", async (original) => {
  const real = await original<typeof import("./client")>();
  class FakeClient {
    readonly entry: (typeof hosts.made)[number];
    private tail: Promise<unknown> = Promise.resolve();
    constructor(options: { log?: (line: string) => void; askAgain?: boolean }) {
      // The service names the log prefix of every connection but the command one.
      options.log?.("probe");
      const label = hosts.line === "probe" ? "command" : hosts.line.split(":")[0]!;
      this.entry = { label, askAgain: options.askAgain ?? false, calls: [], closed: false };
      hosts.made.push(this.entry);
    }
    onState(): void {}
    /** One request at a time, in the order asked, as the real client. */
    call(method: string, params: any): Promise<unknown> {
      const run = this.tail.then(() => {
        if (this.entry.closed) throw new real.HostError("internal", "closed");
        this.entry.calls.push({ method, params });
        return hosts.handler!(this.entry.label, method, params);
      });
      this.tail = run.catch(() => undefined);
      return run;
    }
    async close(): Promise<void> {
      this.entry.closed = true;
    }
  }
  return { ...real, HostClient: FakeClient };
});

vi.mock("vscode", () => {
  class Emitter<T> {
    private listeners: ((v: T) => void)[] = [];
    event = (l: (v: T) => void) => {
      this.listeners.push(l);
      return { dispose: () => undefined };
    };
    fire(v: T) {
      for (const l of this.listeners) l(v);
    }
    dispose() {}
  }
  const none = () => ({ dispose: () => undefined });
  return {
    EventEmitter: Emitter,
    Disposable: class {
      constructor(readonly f: () => void) {}
      dispose() {
        this.f();
      }
    },
    Uri: { file: (p: string) => ({ scheme: "file", fsPath: p, toString: () => "file://" + p }) },
    workspace: {
      workspaceFolders: [] as unknown[],
      onDidChangeWorkspaceFolders: none,
      onDidChangeConfiguration: none,
      getConfiguration: () => ({
        get: (key: string, fallback?: unknown) =>
          key === "root"
            ? process.env.TEST_LEMON_ROOT
            : key === "hostPath"
              ? "/x/host.js"
              : fallback,
      }),
      getWorkspaceFolder: () => undefined,
    },
    window: { state: { focused: true }, onDidChangeWindowState: none },
  };
});

import * as vscode from "vscode";
import { HostError } from "./client";
import { LemonService } from "./service";
import { onStoredHere } from "./stored";
import type { RecordParams } from "./unsent";
import { event, episode, session } from "../test/fixtures";

const folderPath = "/work/project";

function context(stored: Record<string, unknown> = {}) {
  const global = new Map<string, unknown>(Object.entries(stored));
  return {
    extensionPath: "/ext",
    extension: { packageJSON: { version: "1.0.0" } },
    workspaceState: { get: (_k: string, d: unknown) => d, update: async () => undefined },
    globalState: {
      get: (k: string, d: unknown) => (global.has(k) ? global.get(k) : d),
      update: async (k: string, v: unknown) => void global.set(k, v),
      map: global,
    },
  } as never;
}

const settle = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms);
};

/** A journal in memory: events of one workspace with a seq. */
function journalHost(methods: string[]) {
  const events: number[] = [];
  const sleepers: (() => void)[] = [];
  const state = {
    events,
    waits: 0,
    sinces: [] as number[],
    /** A commit: the waits that block end at once. */
    commit(seq: number) {
      events.push(seq);
      for (const wake of sleepers.splice(0)) wake();
    },
  };
  const handler = async (label: string, method: string, params: any): Promise<unknown> => {
    switch (method) {
      case "hello":
        return { protocol: 1, methods };
      case "journal.open":
        return { id: "w1", root: folderPath, name: "project", seq: 0 };
      case "journal.status":
        return { seq: events.at(-1) ?? 0 };
      case "journal.sessions":
        return { sessions: [session({ id: 1, seq: 1 })] };
      case "journal.episodes":
        return { episodes: [episode({ id: 1, seq: 1 })] };
      case "journal.decisions":
        return { decisions: [] };
      case "journal.since": {
        state.sinces.push(params.after);
        const fresh = events.filter((s) => s > params.after);
        return {
          events: fresh.map((seq) => event({ seq, at: Date.now(), workspace: "w1" })),
          sessions: [],
          episodes: [],
          decisions: [],
          last: fresh.at(-1) ?? params.after,
        };
      }
      case "journal.wait": {
        expect(label).toBe("watch");
        state.waits += 1;
        const seq = events.at(-1) ?? 0;
        if (seq > params.after) return { seq, changed: ["w1"] };
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, params.timeoutMs);
          sleepers.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
        const now = events.at(-1) ?? 0;
        return { seq: now, changed: now > params.after ? ["w1"] : [] };
      }
    }
    throw new Error(method);
  };
  return { state, handler };
}

describe("LemonService", () => {
  let root: string;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    root = mkdtempSync(join(tmpdir(), "lemon-service-"));
    process.env.TEST_LEMON_ROOT = root;
    hosts.made.length = 0;
    (vscode.workspace as any).workspaceFolders = [
      { name: "project", index: 0, uri: vscode.Uri.file(folderPath) },
    ];
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
    delete process.env.TEST_LEMON_ROOT;
  });

  const log = { line: (line: string) => void (hosts.line = line) } as never;

  it("waits for the host on its own connection, reads what the wait names and stamps the latency", async () => {
    const host = journalHost(["hello", "journal.since", "journal.wait"]);
    hosts.handler = host.handler;
    const service = new LemonService(context(), log);
    await service.start();
    await settle(0);
    await settle(0);
    expect(service.status).toBe("connected");
    expect(service.delivery).toBe("wait");
    const [command, watch] = hosts.made;
    expect(command?.calls.some((c) => c.method === "journal.wait")).toBe(false);
    expect(watch?.calls.filter((c) => c.method === "journal.wait").length).toBeGreaterThan(0);
    expect(watch?.calls[0]?.params).toMatchObject({ after: 0, timeoutMs: 20_000 });

    // The host commits an event: the wait that was blocked ends, and since reads it.
    const changes: number[] = [];
    service.onDidChange(() => changes.push(service.stateList()[0]!.events.length));
    await settle(30);
    const state = service.stateList()[0]!;
    expect(service.latency.rendered(state.id ?? "", 1, 0, Date.now())).toBe(0);
    const brought: number[][] = [];
    const listener = onStoredHere((events) => brought.push(events.map((e) => e.seq)));
    host.state.commit(1);
    await settle(100);
    listener.dispose();
    expect(state.events.map((e) => e.seq)).toEqual([1]);
    expect(state.after).toBe(1);
    // The session window hears of the same page (section 6.4).
    expect(brought).toEqual([[1]]);
    expect(changes.at(-1)).toBe(1);
    // Samples are taken when the session window reports the rows painted, not when the event arrives.
    expect(service.latency.samples()).toEqual([]);
    expect(service.latency.rendered(state.id ?? "", 1, 1, Date.now())).toBe(1);
    expect(service.latency.samples().map((s) => s.seq)).toEqual([1]);
    expect(service.latency.samples()[0]?.source).toBe("hook");
    // Nothing polls: only the waits reach the host after the first pass.
    expect(command?.calls.filter((c) => c.method === "journal.since")).toHaveLength(1);
    service.dispose();
    expect(hosts.made.every((h) => h.closed)).toBe(true);
  });

  it("polls a host without journal.wait every 1000 ms while focused", async () => {
    const host = journalHost(["hello", "journal.since"]);
    hosts.handler = host.handler;
    const service = new LemonService(context(), log);
    await service.start();
    await settle(0);
    await settle(0);
    expect(service.delivery).toBe("poll");
    const first = host.state.sinces.length;
    await settle(1000);
    await settle(1000);
    expect(host.state.sinces.length).toBeGreaterThanOrEqual(first + 2);
    expect(host.state.waits).toBe(0);
    host.state.commit(1);
    await settle(1000);
    expect(service.stateList()[0]!.events.map((e) => e.seq)).toEqual([1]);
    (vscode.window.state as any).focused = false;
    const before = host.state.sinces.length;
    await settle(4000);
    expect(host.state.sinces.length).toBeLessThanOrEqual(before + 1);
    (vscode.window.state as any).focused = true;
    service.dispose();
  });

  it("stores lastOf per host and resumes from it", async () => {
    const host = journalHost(["hello", "journal.since", "journal.wait"]);
    for (let i = 1; i <= 6000; i++) host.state.events.push(i);
    hosts.handler = host.handler;
    const ctx = context();
    const service = new LemonService(ctx, log);
    await service.start();
    await settle(0);
    await settle(100);
    // The first load starts at the window of 4000 events.
    expect(host.state.sinces[0]).toBe(2000);
    host.state.commit(6001);
    await settle(100);
    service.dispose();
    const stored = (ctx as any).globalState.map.get("lemon.lastSeq");
    expect(stored).toEqual({ [root]: { w1: 6001 } });

    // A reload with 500 more events missed meanwhile starts at the stored value when that is
    // below the window, and at the window otherwise.
    for (let i = 6002; i <= 6500; i++) host.state.events.push(i);
    hosts.made.length = 0;
    host.state.sinces.length = 0;
    const again = new LemonService(context({ "lemon.lastSeq": { [root]: { w1: 2500 } } }), log);
    await again.start();
    await settle(0);
    await settle(100);
    expect(host.state.sinces[0]).toBe(2500);
    again.dispose();
  });

  it("shows the host unreachable after 3 s without an answer, then connected again", async () => {
    const host = journalHost(["hello", "journal.since", "journal.wait"]);
    let down = false;
    hosts.handler = async (label, method, params) => {
      if (down && label === "watch") throw new Error("The host did not answer.");
      return host.handler(label, method, params);
    };
    const service = new LemonService(context(), log);
    await service.start();
    await settle(100);
    expect(service.status).toBe("connected");
    down = true;
    host.state.commit(1);
    // The wait ends and the since after it fails: failures at 0, 250 ms and 1250 ms are not 3 s.
    await settle(100);
    await settle(1000);
    expect(service.status).toBe("connected");
    await settle(2500);
    expect(service.status).toBe("unreachable");
    down = false;
    await settle(2000);
    await settle(100);
    expect(service.status).toBe("connected");
    expect(service.stateList()[0]!.events.map((e) => e.seq)).toEqual([1]);
    service.dispose();
  });

  it("keeps what the person did while no host answers and tells it in order (section 4.3)", async () => {
    const host = journalHost(["hello", "journal.since", "journal.wait"]);
    const told: any[] = [];
    let answers = true;
    hosts.handler = async (label, method, params) => {
      if (method !== "journal.record") return host.handler(label, method, params);
      if (!answers) throw new Error("The host did not answer in time.");
      told.push(params.payload.sha ?? params.payload.command);
      if (params.payload.sha === "refused") throw new HostError("invalid", "Not valid.", true);
      return { stored: 1 };
    };
    const commit = (sha: string): RecordParams => ({
      source: "git",
      payload: { root: "/r", sha, subject: "s", refs: "", files: [] },
    });
    const service = new LemonService(context(), log);
    // Before the first connection: the program of the host is still looked for.
    expect(await service.record(commit("early"))).toBe(0);
    await service.start();
    await settle(0);
    await settle(100);
    expect(told).toEqual(["early"]);
    expect(await service.record(commit("one"))).toBe(1);

    answers = false;
    expect(await service.record(commit("two"))).toBe(0);
    expect(await service.record(commit("refused"))).toBe(0);
    await settle(12_000);
    expect(told).toEqual(["early", "one"]);
    answers = true;
    // What comes now waits behind the older ones.
    expect(await service.record(commit("three"))).toBe(0);
    await settle(5000);
    // A refusal is an answer: that one is not told again.
    expect(told).toEqual(["early", "one", "two", "refused", "three"]);
    expect(await service.record(commit("four"))).toBe(1);
    await settle(20_000);
    expect(told).toHaveLength(6);
    service.dispose();
  });

  it("tells what waits as soon as the host answers again", async () => {
    const host = journalHost(["hello", "journal.since", "journal.wait"]);
    const told: string[] = [];
    let down = false;
    hosts.handler = async (label, method, params) => {
      if (down) throw new Error("connection refused");
      if (method !== "journal.record") return host.handler(label, method, params);
      told.push(params.payload.sha);
      return { stored: 1 };
    };
    const service = new LemonService(context(), log);
    await service.start();
    await settle(100);
    down = true;
    host.state.commit(1);
    await settle(4000);
    expect(service.status).toBe("unreachable");
    // The next look for a host by the records' own clock is 5 s away.
    const params: RecordParams = {
      source: "git",
      payload: { root: "/r", sha: "one", subject: "s", refs: "", files: [] },
    };
    expect(await service.record(params)).toBe(0);
    await settle(0);
    down = false;
    for (let i = 0; i < 40 && service.status !== "connected"; i++) await settle(100);
    expect(service.status).toBe("connected");
    await settle(0);
    expect(told).toEqual(["one"]);
    service.dispose();
  });

  it("tells records in their order also when the host goes while two are on their way", async () => {
    const host = journalHost(["hello", "journal.since", "journal.wait"]);
    const told: string[] = [];
    let lose: ((error: Error) => void) | null = null;
    let away = true;
    hosts.handler = (label, method, params) => {
      if (method !== "journal.record") return host.handler(label, method, params);
      // The connection breaks under the first; the next one meets a host again.
      if (away && !lose) return new Promise((_, reject) => (lose = reject));
      told.push(params.payload.sha);
      return Promise.resolve({ stored: 1 });
    };
    const commit = (sha: string): RecordParams => ({
      source: "git",
      payload: { root: "/r", sha, subject: "s", refs: "", files: [] },
    });
    const service = new LemonService(context(), log);
    await service.start();
    await settle(0);
    await settle(0);
    const both = [service.record(commit("one")), service.record(commit("two"))];
    await settle(0);
    lose!(new Error("The connection to the host closed (exit 1)."));
    away = false;
    await settle(0);
    await Promise.all(both);
    await settle(10_000);
    expect(told).toEqual(["one", "two"]);
    service.dispose();
  });

  it("tells the start of a terminal command in its place, and only to a host that answers now", async () => {
    const host = journalHost(["hello", "journal.since", "journal.wait"]);
    const told: string[] = [];
    const held: (() => void)[] = [];
    let answers = true;
    hosts.handler = async (label, method, params) => {
      if (method !== "journal.record") return host.handler(label, method, params);
      if (!answers) throw new Error("The host did not answer in time.");
      told.push(`${params.source} ${params.payload.command ?? params.payload.sha}`);
      if (params.source === "git") await new Promise<void>((resolve) => held.push(resolve));
      return { stored: params.source === "terminalStart" ? 0 : 1 };
    };
    const start = (command: string) => ({
      root: "/r",
      cwd: "/r",
      command,
      startedAt: 5,
      terminal: "zsh",
    });
    const end = (command: string): RecordParams => ({
      source: "terminal",
      payload: { ...start(command), confidence: "high", exitCode: 0, endedAt: 9, output: "" },
    });
    const service = new LemonService(context(), log);
    // No host answers yet: the start is told to none, and its end waits.
    await service.recordStart(start("early"));
    expect(await service.record(end("early"))).toBe(0);
    await service.start();
    await settle(0);
    await settle(100);
    expect(told.splice(0)).toEqual(["terminal early"]);

    // A commit is on its way: the start stays behind it, and the end behind the start.
    const all = [
      service.record({
        source: "git",
        payload: { root: "/r", sha: "abc1234", subject: "s", refs: "", files: [] },
      }),
      service.recordStart(start("one")),
      service.record(end("one")),
    ];
    await settle(0);
    expect(told).toEqual(["git abc1234"]);
    held.shift()!();
    expect(await Promise.all(all)).toEqual([1, undefined, 1]);
    expect(told.splice(0)).toEqual(["git abc1234", "terminalStart one", "terminal one"]);

    // The host is away while two commands start and end. Their ends wait, their starts are gone.
    answers = false;
    await service.recordStart(start("two"));
    expect(await service.record(end("two"))).toBe(0);
    await service.recordStart(start("three"));
    expect(await service.record(end("three"))).toBe(0);
    answers = true;
    await settle(12_000);
    expect(told.splice(0)).toEqual(["terminal two", "terminal three"]);
    await service.recordStart(start("four"));
    expect(told).toEqual(["terminalStart four"]);
    service.dispose();
  });

  it("tells no start to a host that knows none, says so once, and asks the next one again", async () => {
    const host = journalHost(["hello", "journal.since", "journal.wait"]);
    let started = "2026-12-22T09:00:00Z";
    let knows = false;
    let down = false;
    let asked = 0;
    hosts.handler = async (label, method, params) => {
      if (down) throw new Error("connection refused");
      if (method === "hello")
        return { ...((await host.handler(label, method, params)) as object), host: "h1", started };
      if (method !== "journal.record") return host.handler(label, method, params);
      asked += 1;
      if (params.payload.cwd === "/gone")
        throw new HostError("invalid", "The working folder is outside the workspace.", true);
      if (!knows) throw new HostError("invalid", "Unknown source.", true);
      return { stored: 0 };
    };
    const lines: string[] = [];
    const service = new LemonService(context(), {
      line: (line: string) => {
        hosts.line = line;
        lines.push(line);
      },
    } as never);
    const start = (cwd = "/r") =>
      service.recordStart({ root: "/r", cwd, command: "ls", startedAt: 5, terminal: "zsh" });
    await service.start();
    await settle(0);
    await settle(100);
    // Another refusal says nothing of the host.
    await start("/gone");
    lines.length = 0;
    await start();
    await start();
    await start();
    expect(asked).toBe(2);
    expect(lines).toEqual([
      "This host does not take the start of a terminal command, only its end.",
    ]);

    // The host is updated and starts again.
    down = true;
    host.state.commit(1);
    await settle(4000);
    started = "2026-12-22T10:00:00Z";
    [down, knows] = [false, true];
    for (let i = 0; i < 40 && service.status !== "connected"; i++) await settle(100);
    await start();
    await start();
    expect(asked).toBe(4);
    service.dispose();
  });

  it("starts an agent on a connection of its own, which never says whether the host is down", async () => {
    const host = journalHost(["hello", "journal.since", "journal.wait"]);
    let started: (value: unknown) => void = () => undefined;
    let lost = false;
    hosts.handler = (label, method, params) => {
      if (method === "session.start") {
        if (lost) return Promise.reject(new Error("The connection to the host closed (exit 1)."));
        return new Promise((resolve) => (started = resolve));
      }
      if (method === "journal.session") return Promise.resolve({ session: { id: params.id } });
      return host.handler(label, method, params);
    };
    const service = new LemonService(context(), log);
    await service.start();
    await settle(0);
    await settle(0);
    // None is made before the first command.
    expect(hosts.made).toHaveLength(2);
    const start = service.sessionCalls!.call("session.start", { change: "a" });
    await expect(service.client!.call("journal.session", { id: 7 })).resolves.toEqual({
      session: { id: 7 },
    });
    await settle(0);
    expect(hosts.made).toHaveLength(3);
    expect(hosts.made[2]!.calls.map((c) => c.method)).toEqual(["hello", "session.start"]);
    expect(hosts.made[0]!.calls.some((c) => c.method === "session.start")).toBe(false);
    started({ session: 9 });
    await expect(start).resolves.toEqual({ session: 9 });
    // A start is a write: it is never asked again by itself, and losing it says nothing of the host.
    lost = true;
    await expect(service.sessionCalls!.call("session.start", { change: "b" })).rejects.toThrow(
      "exit 1",
    );
    await settle(4000);
    await settle(4000);
    const starts = hosts.made.flatMap((h) => h.calls).filter((c) => c.method === "session.start");
    expect(starts).toHaveLength(2);
    expect(service.status).toBe("connected");
    // A restart and the end of the window end it.
    const calls = service.sessionCalls!;
    await service.start();
    await settle(0);
    expect(hosts.made[2]!.closed).toBe(true);
    await expect(calls.call("session.start", { change: "c" })).rejects.toThrow("closed");
    service.dispose();
    expect(hosts.made.every((h) => h.closed)).toBe(true);
  });

  // --- the connection of flow.* (section 2.3) -------------------------------------------------

  /** A connected service whose `flow.graph` answers only when the test says so. */
  async function withSlowGraph() {
    const host = journalHost(["hello", "journal.since", "journal.wait"]);
    const graphs: { params: any; answer: (value: unknown) => void }[] = [];
    hosts.handler = (label, method, params) => {
      if (method === "flow.graph") return new Promise((answer) => graphs.push({ params, answer }));
      if (method === "journal.session") return Promise.resolve({ session: { id: params.id } });
      if (method === "changes.list") return Promise.resolve({ files: [] });
      if (method.startsWith("flow.")) return Promise.resolve({ method });
      return host.handler(label, method, params);
    };
    const service = new LemonService(context(), log);
    await service.start();
    await settle(0);
    await settle(0);
    expect(service.status).toBe("connected");
    return { service, graphs, host };
  }
  const of = (label: string) => hosts.made.filter((h) => h.label === label);

  it("a slow flow.graph delays neither journal.session nor changes.list", async () => {
    const { service, graphs } = await withSlowGraph();
    // No child of its own before the first flow call.
    expect(hosts.made.map((h) => h.label)).toEqual(["command", "watch"]);
    const graph = service.flow!.call("flow.graph", { workspace: "w1", level: "module" });
    const node = service.flow!.call("flow.node", { workspace: "w1", node: "m:src" });
    await expect(service.client!.call("journal.session", { id: 7 })).resolves.toEqual({
      session: { id: 7 },
    });
    await expect(service.client!.call("changes.list", {})).resolves.toEqual({ files: [] });
    await settle(0);
    expect(hosts.made.map((h) => h.label)).toEqual(["command", "watch", "flow"]);
    expect(of("command")[0]!.calls.some((c) => c.method.startsWith("flow."))).toBe(false);
    // The flow calls keep their order: the node waits for the graph asked before it.
    expect(of("flow")[0]!.calls.map((c) => c.method)).toEqual(["flow.graph"]);
    graphs[0]!.answer({ nodes: [] });
    await expect(graph).resolves.toEqual({ nodes: [] });
    await expect(node).resolves.toEqual({ method: "flow.node" });
    expect(of("flow")).toHaveLength(1);
    service.dispose();
  });

  it("sends no flow call before journal.open answered for the folder, also after a restart", async () => {
    const { service, graphs, host } = await withSlowGraph();
    let open: () => void = () => undefined;
    const slow = hosts.handler!;
    hosts.handler = async (label, method, params) => {
      if (method === "journal.open") await new Promise<void>((resolve) => (open = resolve));
      return slow(label, method, params);
    };
    await service.start();
    await settle(0);
    const asked = service.flow!.call("flow.graph", { workspace: "w1" });
    await settle(1000);
    expect(of("flow")).toHaveLength(0);
    open();
    await settle(0);
    expect(of("flow")[0]!.calls.map((c) => c.method)).toEqual(["flow.graph"]);
    graphs[0]!.answer("graph");
    await expect(asked).resolves.toBe("graph");
    // A folder that never opens ends the call at its own time limit.
    await service.start();
    await settle(0);
    const never = expect(
      service.flow!.call("flow.graph", { workspace: "w1" }, 5000),
    ).rejects.toMatchObject({ kind: "internal" });
    await settle(5000);
    await never;
    void host;
    service.dispose();
  });

  it("a restart ends the flow calls that wait for a folder at once, and their limit is one for all", async () => {
    const { service } = await withSlowGraph();
    const slow = hosts.handler!;
    hosts.handler = async (label, method, params) => {
      if (method === "journal.open") await new Promise<void>(() => undefined);
      return slow(label, method, params);
    };
    await service.start();
    await settle(0);
    const ended: string[] = [];
    const ask = (name: string) =>
      service
        .flow!.call(name, { workspace: "w1" }, 5000)
        .catch((error: Error) => void ended.push(`${name}: ${error.message}`));
    void ask("flow.graph");
    void ask("flow.node");
    await settle(1000);
    expect(ended).toEqual([]);
    await service.start();
    await settle(0);
    expect(ended).toEqual([
      "flow.graph: The connection to the host is closed.",
      "flow.node: The connection to the host is closed.",
    ]);
    // The second one waited behind the first: both had the same five seconds.
    ended.length = 0;
    void ask("flow.graph");
    void ask("flow.node");
    await settle(4999);
    expect(ended).toEqual([]);
    await settle(1);
    expect(ended).toEqual([
      "flow.graph: The LEMON host is not reachable.",
      "flow.node: The LEMON host is not reachable.",
    ]);
    expect(of("flow")).toHaveLength(0);
    service.dispose();
  });

  it("does not ask a graph that nobody waits for any more when its turn comes", async () => {
    const { service, graphs } = await withSlowGraph();
    let page = 1;
    const ask = (n: number) =>
      service.flow!.call("flow.graph", { workspace: "w1", n }, 15_000, () => page === n);
    const first = ask(1);
    await settle(0);
    page = 2;
    const second = expect(ask(2)).rejects.toMatchObject({ answered: false });
    page = 3;
    const third = ask(3);
    graphs[0]!.answer("one");
    await expect(first).resolves.toBe("one");
    await second;
    await settle(0);
    graphs[1]!.answer("three");
    await expect(third).resolves.toBe("three");
    expect(of("flow")[0]!.calls.map((c) => c.params.n)).toEqual([1, 3]);
    service.dispose();
  });

  it("a lost flow connection never says that the host is down, and asks its reads again", async () => {
    const { service } = await withSlowGraph();
    const slow = hosts.handler!;
    hosts.handler = async (label, method, params) => {
      if (method.startsWith("flow."))
        throw new Error("The connection to the host closed (exit 1).");
      return slow(label, method, params);
    };
    await expect(service.flow!.call("flow.status", { workspace: "w1" })).rejects.toThrow("exit 1");
    await settle(4000);
    expect(service.status).toBe("connected");
    // Only the connection that carries reads alone asks again after it ended.
    expect(hosts.made.map((h) => [h.label, h.askAgain])).toEqual([
      ["command", false],
      ["watch", false],
      ["flow", true],
    ]);
    service.dispose();
  });

  it("dispose and a restart end the flow connection, and nothing opens another one after dispose", async () => {
    const { service } = await withSlowGraph();
    await service.flow!.call("flow.status", { workspace: "w1" });
    expect(of("flow").map((h) => h.closed)).toEqual([false]);
    await service.start();
    await settle(0);
    expect(of("flow").map((h) => h.closed)).toEqual([true]);
    await service.flow!.call("flow.status", { workspace: "w1" });
    expect(of("flow").map((h) => h.closed)).toEqual([true, false]);
    const { flow } = service;
    service.dispose();
    expect(hosts.made.every((h) => h.closed)).toBe(true);
    await expect(flow!.call("flow.status", { workspace: "w1" })).rejects.toThrow("closed");
    expect(of("flow")).toHaveLength(2);
  });
});
