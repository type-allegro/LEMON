import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  HostClient,
  HostError,
  NobodyError,
  SessionCalls,
  hostCommand,
  type ChildLike,
} from "./client.ts";
import { sayRefusalsWith } from "./refusal.ts";

class FakeChild extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();
  killed = false;
  requests: Record<string, unknown>[] = [];
  constructor() {
    super();
    let buffer = "";
    this.stdin.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const at = buffer.indexOf("\n");
        if (at < 0) break;
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        const request = JSON.parse(line) as Record<string, unknown>;
        this.requests.push(request);
        this.onRequest(request);
      }
    });
  }
  onRequest(_request: Record<string, unknown>): void {}
  reply(value: unknown): void {
    this.stdout.write(JSON.stringify(value) + "\n");
  }
  exit(code: number | null): void {
    this.emit("close", code, null);
  }
  kill(): boolean {
    this.killed = true;
    queueMicrotask(() => this.exit(null));
    return true;
  }
}

const asChild = (c: FakeChild) => c as unknown as ChildLike;

function echo(child: FakeChild): void {
  child.onRequest = (r) => child.reply({ jsonrpc: "2.0", id: r.id, result: { method: r.method } });
}

const quick = { backoffMs: 5, maxBackoffMs: 20 };

describe("hostCommand", () => {
  it("executes a binary directly", () => {
    const c = hostCommand("/r/bin/lemonade-host", ["client", "--root", "/r"], "/electron", {});
    expect(c.command).toBe("/r/bin/lemonade-host");
    expect(c.args).toEqual(["client", "--root", "/r"]);
    expect(c.env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });

  it("runs .js and .mjs with the executable as a Node interpreter", () => {
    for (const file of ["/t/fake-host.mjs", "/t/fake-host.js", "C:\\t\\Fake-Host.MJS"]) {
      const c = hostCommand(file, ["client", "--root", "/r"], "/electron", { A: "1" });
      expect(c.command).toBe("/electron");
      expect(c.args).toEqual([file, "client", "--root", "/r"]);
      expect(c.env).toMatchObject({ ELECTRON_RUN_AS_NODE: "1", A: "1" });
    }
  });
});

describe("HostClient framing", () => {
  it("writes one request line and matches the reply by id, in order", async () => {
    const child = new FakeChild();
    echo(child);
    const spawned: { command: string; args: string[] }[] = [];
    const client = new HostClient({
      binary: "/b/lemonade-host",
      root: "/r",
      spawn: (command, args) => {
        spawned.push({ command, args });
        return asChild(child);
      },
      ...quick,
    });
    const [a, b, c] = await Promise.all([
      client.call("a", { x: 1 }),
      client.call("b", {}),
      client.call("c", {}),
    ]);
    expect([a, b, c]).toEqual([{ method: "a" }, { method: "b" }, { method: "c" }]);
    expect(child.requests.map((r) => r.method)).toEqual(["a", "b", "c"]);
    expect(child.requests[0]).toMatchObject({ jsonrpc: "2.0", protocol: 1, params: { x: 1 } });
    const ids = child.requests.map((r) => r.id as string);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z0-9_-]{1,80}$/);
    expect(spawned).toEqual([{ command: "/b/lemonade-host", args: ["client", "--root", "/r"] }]);
    expect(client.spawns).toBe(1);
  });

  it("keeps one request in flight at a time", async () => {
    const child = new FakeChild();
    let held: Record<string, unknown> | null = null;
    child.onRequest = (r) => {
      if (r.method === "slow") held = r;
      else child.reply({ jsonrpc: "2.0", id: r.id, result: {} });
    };
    const client = new HostClient({
      binary: "x",
      root: "/r",
      spawn: () => asChild(child),
      ...quick,
    });
    const slow = client.call("slow", {});
    const fast = client.call("fast", {});
    await new Promise((r) => setTimeout(r, 30));
    expect(child.requests.map((r) => r.method)).toEqual(["slow"]);
    child.reply({ jsonrpc: "2.0", id: (held as unknown as Record<string, unknown>).id, result: 1 });
    expect(await slow).toBe(1);
    await fast;
    expect(child.requests.map((r) => r.method)).toEqual(["slow", "fast"]);
  });

  it("turns an error reply into a HostError with the kind", async () => {
    const child = new FakeChild();
    child.onRequest = (r) =>
      child.reply({
        jsonrpc: "2.0",
        id: r.id,
        error: { code: -32000, message: "Not current.", data: { kind: "stale" } },
      });
    const client = new HostClient({
      binary: "x",
      root: "/r",
      spawn: () => asChild(child),
      ...quick,
    });
    const error = await client.call("journal.decide", {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HostError);
    expect(error).toMatchObject({ kind: "stale", answered: true, message: "Not current." });
  });

  it("says a coded refusal in the person's language", async () => {
    sayRefusalsWith(({ code, args }) => `${code} ${JSON.stringify(args)}`);
    try {
      const child = new FakeChild();
      const coded = { code: "file.refused.none", args: { path: "a.ts" }, text: "No file." };
      child.onRequest = (r) =>
        child.reply({
          jsonrpc: "2.0",
          id: r.id,
          error: { code: -32000, message: "No file.", data: { kind: "not_found", coded } },
        });
      const client = new HostClient({
        binary: "x",
        root: "/r",
        spawn: () => asChild(child),
        ...quick,
      });
      const error = await client.call("journal.file", {}).catch((e: unknown) => e);
      expect(error).toMatchObject({
        kind: "not_found",
        answered: true,
        message: 'file.refused.none {"path":"a.ts"}',
      });
    } finally {
      sayRefusalsWith(null);
    }
  });

  it("drops the child on a reply with another id", async () => {
    const child = new FakeChild();
    child.onRequest = () => child.reply({ jsonrpc: "2.0", id: "other", result: {} });
    const client = new HostClient({
      binary: "x",
      root: "/r",
      spawn: () => asChild(child),
      ...quick,
    });
    await expect(client.call("a", {}, 500)).rejects.toMatchObject({
      kind: "internal",
      answered: false,
    });
    expect(child.killed).toBe(true);
  });

  it("refuses a request of 16 MiB or more", async () => {
    const client = new HostClient({
      binary: "x",
      root: "/r",
      spawn: () => asChild(new FakeChild()),
      ...quick,
    });
    await expect(client.call("a", { text: "x".repeat(16 * 1024 * 1024) })).rejects.toMatchObject({
      kind: "invalid",
    });
  });
});

describe("HostClient time and restart", () => {
  it("times out a call, kills the child and spawns a new one for the next call", async () => {
    const children: FakeChild[] = [];
    const client = new HostClient({
      binary: "x",
      root: "/r",
      spawn: () => {
        const child = new FakeChild();
        if (children.length > 0) echo(child);
        children.push(child);
        return asChild(child);
      },
      ...quick,
    });
    const states: string[] = [];
    client.onState((s) => states.push(s));
    await expect(client.call("hang", {}, 40)).rejects.toMatchObject({ kind: "internal" });
    expect(children[0]?.killed).toBe(true);
    await expect(client.call("again", {}, 1000)).resolves.toEqual({ method: "again" });
    expect(children).toHaveLength(2);
    expect(states).toEqual(["unreachable", "connected"]);
  });

  it("rejects the request in flight when the child exits, then restarts with backoff", async () => {
    const children: FakeChild[] = [];
    const times: number[] = [];
    const client = new HostClient({
      binary: "x",
      root: "/r",
      spawn: () => {
        times.push(Date.now());
        const child = new FakeChild();
        if (children.length === 0) child.onRequest = () => child.exit(6);
        else echo(child);
        children.push(child);
        return asChild(child);
      },
      backoffMs: 60,
      maxBackoffMs: 200,
    });
    await expect(client.call("a", {}, 1000)).rejects.toMatchObject({
      kind: "internal",
      message: expect.stringContaining("exit 6"),
    });
    await expect(client.call("b", {}, 1000)).resolves.toEqual({ method: "b" });
    expect(children).toHaveLength(2);
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(50);
    // the request that failed is not sent again
    expect(children[1]?.requests.map((r) => r.method)).toEqual(["b"]);
  });

  it("a connection of reads asks the request again once, on a new child, after its child ended", async () => {
    const children: FakeChild[] = [];
    let endings = 1;
    const client = new HostClient({
      binary: "x",
      root: "/r",
      askAgain: true,
      spawn: () => {
        const child = new FakeChild();
        if (endings-- > 0) child.onRequest = () => child.exit(1);
        else echo(child);
        children.push(child);
        return asChild(child);
      },
      ...quick,
    });
    const states: string[] = [];
    client.onState((s) => states.push(s));
    const first = client.call("flow.graph", {}, 1000);
    const second = client.call("flow.node", {}, 1000);
    await expect(first).resolves.toEqual({ method: "flow.graph" });
    await expect(second).resolves.toEqual({ method: "flow.node" });
    expect(children.map((c) => c.requests.map((r) => r.method))).toEqual([
      ["flow.graph"],
      ["flow.graph", "flow.node"],
    ]);
    expect(states).toEqual(["connected"]);

    // Once, not for ever: a request that ends the connection twice fails.
    endings = 2;
    children.at(-1)!.exit(0);
    await expect(client.call("flow.find", {}, 1000)).rejects.toThrow("exit 1");
    expect(children.slice(2).map((c) => c.requests.map((r) => r.method))).toEqual([
      ["flow.find"],
      ["flow.find"],
    ]);
  });

  it("a connection of reads does not ask again after the time limit or a refusal", async () => {
    const children: FakeChild[] = [];
    const client = new HostClient({
      binary: "x",
      root: "/r",
      askAgain: true,
      spawn: () => {
        const child = new FakeChild();
        child.onRequest = (r) => {
          if (r.method === "refused")
            child.reply({ jsonrpc: "2.0", id: r.id, error: { data: { kind: "invalid" } } });
        };
        children.push(child);
        return asChild(child);
      },
      ...quick,
    });
    await expect(client.call("refused", {}, 1000)).rejects.toMatchObject({ answered: true });
    await expect(client.call("silent", {}, 50)).rejects.toThrow("in time");
    expect(children.flatMap((c) => c.requests.map((r) => r.method))).toEqual(["refused", "silent"]);
  });

  it("tells a host that is not there from one that says nothing", async () => {
    const asked = async (onRequest: (child: FakeChild) => void) => {
      const client = new HostClient({
        binary: "x",
        root: "/r",
        patient: false,
        spawn: () => {
          const child = new FakeChild();
          child.onRequest = () => onRequest(child);
          return asChild(child);
        },
        ...quick,
      });
      return client.call("hello", {}, 60).catch((error: unknown) => error);
    };
    // With 1 it could not even look, as in a data folder that is a file.
    for (const code of [5, 1])
      expect(await asked((child) => child.exit(code)), String(code)).toBeInstanceOf(NobodyError);
    const silent = [
      () => undefined,
      (child: FakeChild) => child.exit(6),
      (child: FakeChild) => child.exit(null),
    ];
    for (const [at, one] of silent.entries()) {
      const error = await asked(one);
      expect(error, String(at)).toBeInstanceOf(HostError);
      expect(error, String(at)).not.toBeInstanceOf(NobodyError);
    }
  });

  it("met nobody when its program does not start, and somebody when the window closes it", async () => {
    const options = { binary: "x", root: "/r", patient: false, ...quick };
    const failing = new HostClient({
      ...options,
      spawn: () => {
        throw new Error("EACCES");
      },
    });
    const error = await failing.call("hello", {}, 60).catch((one: unknown) => one);
    expect(error).toBeInstanceOf(NobodyError);
    expect((error as Error).message).toMatch(/EACCES/);
    const closing = new HostClient({ ...options, spawn: () => asChild(new FakeChild()) });
    const asked = closing.call("hello", {}, 5_000).catch((one: unknown) => one);
    await new Promise((done) => setTimeout(done, 10));
    await closing.close(true);
    expect(await asked).not.toBeInstanceOf(NobodyError);
  });

  it("starts serve once on exit code 5 and retries the same request", async () => {
    let serving = false;
    let serveStarts = 0;
    const children: FakeChild[] = [];
    const client = new HostClient({
      binary: "x",
      root: "/r",
      spawn: () => {
        const child = new FakeChild();
        child.onRequest = (r) => {
          if (!serving) child.exit(5);
          else child.reply({ jsonrpc: "2.0", id: r.id, result: { ok: true } });
        };
        children.push(child);
        return asChild(child);
      },
      startServe: async () => {
        serveStarts += 1;
        setTimeout(() => (serving = true), 60);
      },
      ...quick,
    });
    const result = await client.call("hello", {}, 3000);
    expect(result).toEqual({ ok: true });
    expect(serveStarts).toBe(1);
    expect(client.serveStarts).toBe(1);
    expect(children.length).toBeGreaterThan(1);
    // Every attempt carried the same request.
    expect(new Set(children.flatMap((c) => c.requests.map((r) => r.method)))).toEqual(
      new Set(["hello"]),
    );
  });

  it("does not start serve again within the interval", async () => {
    let serveStarts = 0;
    const client = new HostClient({
      binary: "x",
      root: "/r",
      spawn: () => {
        const child = new FakeChild();
        child.onRequest = () => child.exit(5);
        return asChild(child);
      },
      startServe: async () => {
        serveStarts += 1;
      },
      backoffMs: 1,
      maxBackoffMs: 2,
      serveIntervalMs: 200,
    });
    await client.call("hello", {}, 40).catch(() => undefined);
    await client.call("hello", {}, 40).catch(() => undefined);
    expect(serveStarts).toBe(1);
    await new Promise((r) => setTimeout(r, 220));
    await client.call("hello", {}, 40).catch(() => undefined);
    expect(serveStarts).toBe(2);
  });

  it("reports an unreachable host when the program cannot be spawned", async () => {
    const client = new HostClient({
      binary: "x",
      root: "/r",
      spawn: () => {
        throw new Error("ENOENT");
      },
      ...quick,
    });
    await expect(client.call("a", {}, 200)).rejects.toMatchObject({ kind: "internal" });
  });

  it("rejects calls after close", async () => {
    const child = new FakeChild();
    echo(child);
    const client = new HostClient({
      binary: "x",
      root: "/r",
      spawn: () => asChild(child),
      ...quick,
    });
    await client.call("a", {});
    const closing = client.close();
    child.exit(0);
    await closing;
    await expect(client.call("b", {})).rejects.toMatchObject({ kind: "internal" });
  });
});

// The session commands of a window (docs/extension.md section 2.3): what waits for an agent holds
// back neither the command connection nor another session.
describe("SessionCalls", () => {
  type Held = { method: string; params: Record<string, unknown>; answer: (v: unknown) => void };

  /** Connections whose requests answer when the test says so, but for `hello`. */
  function rig() {
    const made: { sent: Held[]; closed: boolean }[] = [];
    const commands: string[] = [];
    let helloWaits: Promise<void> | null = null;
    const make = () => {
      const entry = { sent: [] as Held[], closed: false };
      made.push(entry);
      return {
        call: async (method: string, params: Record<string, unknown>) => {
          if (method === "hello") return helloWaits;
          return new Promise((answer) => entry.sent.push({ method, params, answer }));
        },
        close: async () => void (entry.closed = true),
      } as unknown as HostClient;
    };
    const command = {
      call: async (method: string) => {
        commands.push(method);
        return { id: 1 };
      },
    } as unknown as HostClient;
    return {
      calls: new SessionCalls(command, make),
      made,
      commands,
      holdHello: (until: Promise<void>) => void (helloWaits = until),
    };
  }
  const turn = () => new Promise((resolve) => setTimeout(resolve, 5));

  it("opens the connection before the first command, once, and the command takes it", async () => {
    const { calls, made } = rig();
    calls.prepare();
    calls.prepare();
    await turn();
    calls.prepare();
    expect(made).toHaveLength(1);
    const start = calls.call("session.start", { change: "a" });
    await turn();
    expect(made.map((c) => c.sent.map((r) => r.method))).toEqual([["session.start"]]);
    made[0]!.sent[0]!.answer("a");
    await expect(start).resolves.toBe("a");
    calls.close();
    expect(made[0]!.closed).toBe(true);
    calls.prepare();
    expect(made).toHaveLength(1);
  });

  it("a command that comes while the connection opens waits for it and makes no other", async () => {
    const { calls, made, holdHello } = rig();
    let opened: () => void = () => undefined;
    holdHello(new Promise((resolve) => (opened = resolve)));
    calls.prepare();
    const start = calls.call("session.start", { change: "a" });
    await turn();
    expect(made.map((c) => c.sent)).toEqual([[]]);
    opened();
    await turn();
    expect(made).toHaveLength(1);
    made[0]!.sent[0]!.answer("a");
    await expect(start).resolves.toBe("a");
  });

  it("a connection that does not open says nothing, and the first command opens one", async () => {
    const { calls, made, holdHello } = rig();
    holdHello(
      Promise.reject(new Error("The connection to LEMON's background program closed (exit 1).")),
    );
    calls.prepare();
    await turn();
    expect(made.map((c) => c.closed)).toEqual([true]);
    holdHello(Promise.resolve());
    calls.prepare();
    expect(made).toHaveLength(1);
    const start = calls.call("session.start", { change: "a" });
    await turn();
    expect(made).toHaveLength(2);
    made[1]!.sent[0]!.answer("a");
    await expect(start).resolves.toBe("a");
  });

  it("a start that waits holds back neither a read, nor another start, nor another session", async () => {
    const { calls, made, commands } = rig();
    const slow = calls.call("session.start", { change: "a" });
    await turn();
    const second = calls.call("session.start", { change: "b" });
    const other = calls.call("session.send", { session: 2, text: "Go on", change: "c" });
    await turn();
    expect(made.map((c) => c.sent.map((r) => r.method))).toEqual([
      ["session.start"],
      ["session.start"],
      ["session.send"],
    ]);
    // None of them went on the connection of the window's reads.
    expect(commands).toEqual([]);
    made[1]!.sent[0]!.answer("b");
    made[2]!.sent[0]!.answer("c");
    await expect(second).resolves.toBe("b");
    await expect(other).resolves.toBe("c");
    // One connection stays for the next command; the others end with their answer.
    await turn();
    expect(made.map((c) => c.closed)).toEqual([false, false, true]);
    made[0]!.sent[0]!.answer("a");
    await expect(slow).resolves.toBe("a");
    await turn();
    expect(made.map((c) => c.closed)).toEqual([true, false, true]);
    const next = calls.call("session.start", { change: "d" });
    await turn();
    expect(made).toHaveLength(3);
    made[1]!.sent[1]!.answer("d");
    await expect(next).resolves.toBe("d");
  });

  it("keeps the commands of one session in the order they were given", async () => {
    const { calls, made } = rig();
    const resume = calls.call("session.resume", { session: 1, change: "a" });
    const send = calls.call("session.send", { session: 1, text: "Go on", change: "b" });
    await turn();
    expect(made.flatMap((c) => c.sent.map((r) => r.method))).toEqual(["session.resume"]);
    made[0]!.sent[0]!.answer({ id: 1 });
    await resume;
    await turn();
    expect(made.flatMap((c) => c.sent.map((r) => r.method))).toEqual([
      "session.resume",
      "session.send",
    ]);
    made[0]!.sent[1]!.answer({ id: 1 });
    await send;
  });

  it("sends a stop at once, and refuses what that session has not been sent yet", async () => {
    const { calls, made, commands } = rig();
    const resume = calls.call("session.resume", { session: 1, change: "a" });
    const send = calls
      .call("session.send", { session: 1, text: "Go on", change: "b" })
      .catch((error: unknown) => error);
    await turn();
    await calls.call("session.stop", { session: 1, change: "c" });
    expect(commands).toEqual(["session.stop"]);
    made[0]!.sent[0]!.answer({ id: 1 });
    await resume;
    expect(await send).toMatchObject({ kind: "invalid", answered: true });
    expect(made.flatMap((c) => c.sent.map((r) => r.method))).toEqual(["session.resume"]);
    // A message given after the stop goes: it continues the stopped session.
    const later = calls.call("session.send", { session: 1, text: "Again", change: "d" });
    await turn();
    made[0]!.sent[1]!.answer({ id: 1 });
    await expect(later).resolves.toEqual({ id: 1 });
  });

  it("a stop is not overtaken by a message whose connection is still being made", async () => {
    const { calls, made, holdHello } = rig();
    let connected: () => void = () => undefined;
    holdHello(new Promise((resolve) => (connected = resolve)));
    const send = calls
      .call("session.send", { session: 1, text: "Go on", change: "a" })
      .catch((error: unknown) => error);
    await turn();
    await calls.call("session.stop", { session: 1, change: "b" });
    connected();
    expect(await send).toBeInstanceOf(HostError);
    expect(made.flatMap((c) => c.sent)).toEqual([]);
  });

  it("says the refusal of a stopped command in the person's language", async () => {
    sayRefusalsWith(({ code }) => `ko ${code}`);
    try {
      const { calls, made } = rig();
      const resume = calls.call("session.resume", { session: 1, change: "a" });
      const send = calls
        .call("session.send", { session: 1, text: "Go on", change: "b" })
        .catch((error: unknown) => error);
      await turn();
      await calls.call("session.stop", { session: 1, change: "c" });
      made[0]!.sent[0]!.answer({ id: 1 });
      await resume;
      expect(await send).toMatchObject({ message: "ko session.refused.stopped" });
    } finally {
      sayRefusalsWith(null);
    }
  });

  it("ends every connection with the window, and makes none after it", async () => {
    const { calls, made } = rig();
    void calls.call("session.start", { change: "a" });
    void calls.call("session.start", { change: "b" });
    await turn();
    calls.close();
    expect(made.map((c) => c.closed)).toEqual([true, true]);
    await expect(calls.call("session.start", { change: "c" })).rejects.toMatchObject({
      answered: false,
    });
    expect(made).toHaveLength(2);
  });
});
