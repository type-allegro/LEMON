// desktop/hosts.cts against a stand-in child process (desktop/testing/standin.mjs), started through
// the injected spawn, with a clock that only moves when a test moves it. Every test works in its own
// temporary folder, and every test ends by closing the manager and proving that no child is left.
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi, type Mock } from "vitest";
import type * as H from "./hosts.cts";
import type * as LS from "./link-state.cts";
import type { BridgeReply, ClientState, HostRef, HostView } from "./shapes.cts";
import { FakeClock, standInSpawn, type Plans } from "./testing/fakes.ts";
import { loadCts, unloadCts } from "./testing/load.ts";

let M: typeof H;
let L: typeof LS;
const repo = fileURLToPath(new URL("..", import.meta.url));
const before = {
  top: readdirSync(repo).sort(),
  desktop: readdirSync(join(repo, "desktop")).sort(),
};
beforeAll(async () => {
  M = await loadCts<typeof H>("hosts");
  L = await loadCts<typeof LS>("link-state");
});
afterAll(() => {
  unloadCts();
  // Nothing a test wrote is outside its temporary folder: the repository folder is as it was.
  expect(readdirSync(repo).sort()).toEqual(before.top);
  expect(readdirSync(join(repo, "desktop")).sort()).toEqual(before.desktop);
  expect(readdirSync(tmpdir()).filter((name) => name.startsWith("lemon-hosts-"))).toEqual([]);
});

const LOCAL_KEY = "11".repeat(32);
const REMOTE_KEY = "22".repeat(32);
const BINARY = "lemon-host-under-test";
const fingerprintOf = (key: string) => {
  const hex = createHash("sha256").update(Buffer.from(key, "hex")).digest("hex").slice(0, 16);
  return { ref: ("h-" + hex) as HostRef, fingerprint: L.fingerprintFromHex(hex) };
};

interface Env {
  dir: string;
  root: string;
  file: string;
  clock: FakeClock;
  sp: ReturnType<typeof standInSpawn>;
  serves: Mock<() => Promise<undefined>>;
  opened: H.Hosts[];
}
const envs: Env[] = [];
function env(plans: Plans = {}): Env {
  const dir = mkdtempSync(join(tmpdir(), "lemon-hosts-"));
  const root = join(dir, "host");
  mkdirSync(root, { recursive: true });
  const made: Env = {
    dir,
    root,
    file: join(dir, "data", "remote.json"),
    clock: new FakeClock(),
    sp: standInSpawn({ identity: { key: LOCAL_KEY }, ...plans }),
    serves: vi.fn<() => Promise<undefined>>(async () => undefined),
    opened: [],
  };
  envs.push(made);
  return made;
}
/** The same folders with a new manager, as after an app restart. */
function restarted(e: Env, plans: Plans = {}): Env {
  const next: Env = {
    ...e,
    clock: new FakeClock(),
    sp: standInSpawn({ identity: { key: LOCAL_KEY }, ...plans }),
    serves: vi.fn<() => Promise<undefined>>(async () => undefined),
    opened: [],
  };
  envs.push(next);
  return next;
}
function open(e: Env, extra: Partial<H.HostsOptions> = {}): H.Hosts {
  const hosts = M.createHosts({
    binary: BINARY,
    root: e.root,
    file: e.file,
    startLocal: e.serves,
    spawn: e.sp.spawn,
    clock: e.clock,
    addresses: () => ["127.0.0.1", "100.64.0.9", "192.168.1.4"],
    ...extra,
  });
  e.opened.push(hosts);
  return hosts;
}
/** A profile of a paired host, as "lemon-host pair add" writes it. */
function addProfile(e: Env, key = REMOTE_KEY, name = "Desk", port = 47100) {
  const { ref, fingerprint } = fingerprintOf(key);
  mkdirSync(join(e.root, "hosts"), { recursive: true });
  writeFileSync(
    join(e.root, "hosts", ref + ".json"),
    JSON.stringify({ name, client: "127.0.0.1", host: "127.0.0.1", port, peerKey: key }),
  );
  return { ref, fingerprint };
}

const until = (check: () => unknown, timeout = 10_000) =>
  vi.waitFor(check, { timeout, interval: 10 });
function result<T = unknown>(reply: BridgeReply): T {
  if (!reply.ok) throw new Error("refused: " + JSON.stringify(reply.error));
  return reply.result as T;
}
function refusal(reply: BridgeReply) {
  if (reply.ok) throw new Error("expected a refusal, got " + JSON.stringify(reply.result));
  return reply.error;
}
async function views(h: H.Hosts) {
  return result<{ hosts: HostView[]; current: string }>(await h.call("hosts.list", {}));
}
async function view(h: H.Hosts, ref = "local"): Promise<HostView> {
  const found = (await views(h)).hosts.find((v) => v.ref === ref);
  if (!found) throw new Error("no host " + ref);
  return found;
}
async function connected(h: H.Hosts, ref = "local") {
  await until(async () => expect((await view(h, ref)).state).toBe("connected"));
}
async function state(h: H.Hosts, ref: string, want: string, reason?: string) {
  await until(async () => {
    const v = await view(h, ref);
    expect(v.state).toBe(want);
    if (reason !== undefined) expect(v.reason).toBe(reason);
  });
}
const log = (e: Env) => {
  const path = join(e.root, "standin-log.jsonl");
  return existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as string)
    : [];
};
const methods = (e: Env) => log(e).map((l) => (JSON.parse(l) as { method: string }).method);
const savedState = (e: Env) => JSON.parse(readFileSync(e.file, "utf8")) as ClientState;
const alive = (pid: number | undefined) => {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
};
const quiet = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

/** The processes are gone. They are real ones: the test's plans say `real: true`. */
async function gone(pids: Array<number | undefined>) {
  if (pids.some((pid) => pid === undefined)) throw new Error("no pid: the plans lack real: true");
  await vi.waitFor(
    () => {
      for (const pid of pids)
        if (alive(pid)) throw new Error("process " + pid + " is still running");
    },
    { timeout: 5000, interval: 20 },
  );
}

afterEach(async () => {
  const done = envs.splice(0);
  for (const e of done) {
    const closing = Promise.all(e.opened.map((h) => h.close()));
    const nudge = setInterval(() => e.clock.advance(2000), 50);
    await closing;
    clearInterval(nudge);
  }
  for (const e of done) {
    // The check that no child is left: every pid that was ever spawned is gone, and every
    // stand-in that ran inside the test has ended.
    await gone(e.sp.calls.flatMap((c) => (c.pid === undefined ? [] : [c.pid])));
    await vi.waitFor(() => expect(e.sp.running()).toBe(0), { timeout: 5000, interval: 20 });
    try {
      chmodSync(join(e.dir, "data"), 0o700);
    } catch {
      // Never made read-only.
    }
    rmSync(e.dir, { recursive: true, force: true });
  }
});

const edit = (change: string, base = 0) => ({ project: "p-1", base, change, edit: { op: "fold" } });
const keyed = (args: string[]) => ({ key: args.includes("--link") ? REMOTE_KEY : LOCAL_KEY });

/** How far a clock offset may be from the truth: half of the longest wait for hello. */
const CLOCK_SLACK_MS = 30_000;

describe("connect and hello", () => {
  it("spawns one child per host with an argument array, writes hello at once and connects on the pinned key", async () => {
    const e = env({ client: keyed });
    const remote = addProfile(e);
    const h = open(e);
    await connected(h);
    await connected(h, remote.ref);
    const clients = e.sp.clients();
    expect(clients.length).toBe(2);
    const local = clients.find((c) => !c.args.includes("--link"));
    const linked = clients.find((c) => c.args.includes("--link"));
    expect(local?.args).toEqual(["client", "--root", e.root]);
    expect(linked?.args).toEqual([
      "client",
      "--root",
      e.root,
      "--link",
      join(e.root, "hosts", remote.ref + ".json"),
    ]);
    for (const call of e.sp.calls) {
      expect(call.command).toBe(BINARY);
      expect(call.options.windowsHide).toBe(true);
      expect(call.options.shell).toBe(false);
    }
    expect(e.sp.calls.find((c) => c.args[0] === "identity")?.args).toEqual([
      "identity",
      "--root",
      e.root,
    ]);

    const list = await views(h);
    expect(list.current).toBe("local");
    expect(list.hosts.map((v) => v.ref)).toEqual(["local", remote.ref]);
    const [mine, theirs] = list.hosts as [HostView, HostView];
    expect(mine).toMatchObject({
      label: "This computer",
      local: true,
      state: "connected",
      reason: null,
      protocol: 1,
      os: "linux",
      autoConnect: true,
    });
    expect(mine.fingerprint).toBe(fingerprintOf(LOCAL_KEY).fingerprint);
    expect(mine.methods).toContain("project.list");
    expect(theirs).toMatchObject({ label: "Desk", local: false, fingerprint: remote.fingerprint });
    // The estimate is off by at most half the time hello took. Here that is the start of the child,
    // which takes seconds on a busy machine, and never more than half of HELLO_LIMIT_MS.
    expect(Math.abs(mine.clockOffsetMs ?? 99999)).toBeLessThan(CLOCK_SLACK_MS);
    // hello was the first line each child read.
    expect(methods(e)[0]).toBe("hello");
    expect(methods(e).filter((m) => m === "hello").length).toBe(2);
    // The renderer never sees a key, an address or a path.
    const text = JSON.stringify(list);
    for (const secret of [LOCAL_KEY, REMOTE_KEY, "127.0.0.1", e.root, e.dir]) {
      expect(text).not.toContain(secret);
    }
  });

  it("answers calls in order and returns the host's errors with their kind", async () => {
    const e = env();
    const h = open(e);
    await connected(h);
    const replies = await Promise.all([
      h.call("project.list", {}),
      h.call("host.status", {}),
      h.call("project.list", {}),
    ]);
    expect(replies[0]).toEqual({ ok: true, result: { projects: [] } });
    expect(refusal(replies[1]!)).toMatchObject({
      kind: "unsupported",
      message: "Unsupported command",
    });
    expect(replies[2]).toEqual({ ok: true, result: { projects: [] } });
    expect(methods(e)).toEqual(["hello", "project.list", "host.status", "project.list"]);
  });

  it("a hello of another protocol or another host is incompatible and the child is closed, not respawned", async () => {
    const e = env({ client: [{ protocol: 2, real: true }] });
    const h = open(e);
    await state(h, "local", "incompatible", "protocol");
    expect(refusal(await h.call("project.list", {}))).toMatchObject({
      kind: "incompatible",
      data: { host: "local", state: "incompatible" },
    });
    e.clock.advance(600_000);
    expect(e.sp.clients().length).toBe(1);
    await gone([e.sp.clients()[0]?.pid]);
    const other = env({ client: [{ key: "33".repeat(32) }] });
    const g = open(other);
    await state(g, "local", "incompatible", "identity");
    expect(JSON.stringify(await views(g))).not.toContain("33".repeat(32));
  });

  it("a method that the host does not list is unsupported and not sent", async () => {
    const e = env({ client: [{ methods: ["hello"] }] });
    const h = open(e);
    await connected(h);
    expect(refusal(await h.call("project.list", {})).kind).toBe("unsupported");
    expect(methods(e)).toEqual(["hello"]);
  });

  it("the clock offset is reported and shown as a note above 120 s, and nothing else changes", async () => {
    const e = env({ client: [{ clockOffsetMs: 3_600_000 }] });
    const h = open(e);
    await connected(h);
    const v = await view(h);
    expect(Math.abs((v.clockOffsetMs ?? 0) - 3_600_000)).toBeLessThan(CLOCK_SLACK_MS);
    expect(v.detail).toBe("Connected. This computer's clock differs by 60 min.");
  });
});

describe("exit codes lead to the documented state and respawn schedule", () => {
  it.each([
    [2, "waiting"],
    [4, "address"],
    [5, "starting"],
    [6, "dropped"],
  ] as const)(
    "exit %i: connecting (%s), respawn after 0.5 s, then connected",
    async (code, reason) => {
      const e = env({
        client: [
          { exit: code, stderr: "listen failed on 100.64.0.9:47100 in /home/ann/.local/share" },
          {},
        ],
      });
      const h = open(e);
      await state(h, "local", "connecting", reason);
      await until(() => expect(e.clock.nextDelay()).toBe(500));
      const v = await view(h);
      expect(v.detail).not.toMatch(/100\.64|\/home/);
      expect(v.detail).toContain("<address>");
      e.clock.advance(499);
      expect(e.sp.clients().length).toBe(1);
      e.clock.advance(1);
      await until(() => expect(e.sp.clients().length).toBe(2));
      await connected(h);
      expect(e.serves).toHaveBeenCalledTimes(code === 5 ? 1 : 0);
    },
  );

  it("the delays are 0.5, 1, 2, 4, 5 and 5 seconds, and serve is started at most every 10 s on exit 5", async () => {
    const e = env({ client: [{ exit: 5 }] });
    const h = open(e);
    const expected = [500, 1000, 2000, 4000, 5000, 5000];
    const serves: number[] = [];
    for (const [index, delay] of expected.entries()) {
      await until(() => expect(e.clock.nextDelay()).toBe(delay));
      serves.push(e.serves.mock.calls.length);
      e.clock.advance(delay - 1);
      expect(e.sp.clients().length).toBe(index + 1);
      e.clock.advance(1);
      await until(() => expect(e.sp.clients().length).toBe(index + 2));
    }
    // Exits 1 to 5 came within 10 s of the first: one serve. The sixth came after 12.5 s: a second one.
    expect(serves).toEqual([1, 1, 1, 1, 1, 2]);
    await until(() => expect(e.serves.mock.calls.length).toBe(2));
    await state(h, "local", "connecting", "starting");
  });

  it.each([
    [1, "setup"],
    [3, "key"],
  ] as const)("exit %i: refused (%s) and no respawn", async (code, reason) => {
    const e = env({ client: [{ exit: code }] });
    const h = open(e);
    await state(h, "local", "refused", reason);
    e.clock.advance(60_000);
    e.clock.advance(600_000);
    expect(e.sp.clients().length).toBe(1);
    expect(refusal(await h.call("project.list", {}))).toMatchObject({
      kind: "refused",
      data: { host: "local", state: "refused" },
    });
    expect(e.serves).not.toHaveBeenCalled();
    // Retry starts a child again.
    result(await h.call("hosts.connect", { host: "local" }));
    await until(() => expect(e.sp.clients().length).toBe(2));
  });

  it("a connected host that exits is lost, then respawned and connected again", async () => {
    const e = env({ client: [{ exitAfterHello: true, exitCode: 6 }, { exit: 2 }, {}] });
    const h = open(e);
    await state(h, "local", "lost", "dropped");
    expect((await view(h)).lastConnected).not.toBeNull();
    await until(() => expect(e.clock.nextDelay()).toBe(500));
    e.clock.advance(500);
    await state(h, "local", "lost", "waiting");
    await until(() => expect(e.clock.nextDelay()).toBe(1000));
    e.clock.advance(1000);
    await connected(h);
    expect(e.sp.clients().length).toBe(3);
  });

  it("a child that never answers hello is killed after 60 s and respawned", async () => {
    const e = env({ client: [{ silent: true, real: true }, {}] });
    const h = open(e);
    await until(() => expect(e.sp.clients().length).toBe(1));
    await until(() => expect(e.clock.nextDelay()).toBe(60_000));
    const first = e.sp.clients()[0]?.pid;
    e.clock.advance(60_000);
    await state(h, "local", "connecting", "timeout");
    await gone([first]);
    e.clock.advance(500);
    await connected(h);
  });

  it("when the local identity cannot be read the host is starting, serve is started and identity is tried again", async () => {
    const e = env({ identity: { identityExit: 1 } });
    const h = open(e);
    await state(h, "local", "connecting", "starting");
    await until(() => expect(e.serves).toHaveBeenCalledTimes(1));
    expect(e.sp.clients().length).toBe(0);
    e.clock.advance(500);
    await until(() => expect(e.sp.calls.filter((c) => c.args[0] === "identity").length).toBe(2));
  });
});

describe("calls", () => {
  it("a call past 35 s is lost: it and the queue are rejected with away, the child is killed and respawned", async () => {
    const e = env({ client: [{ real: true }, {}] });
    const h = open(e);
    await connected(h);
    const first = e.sp.clients()[0]?.pid;
    let settled = false;
    const held = h.call("project.list", { hold: true }).then((r) => ((settled = true), r));
    const waiting = h.call("project.list", {});
    await until(() => expect(methods(e).length).toBe(2));
    e.clock.advance(34_999);
    await quiet(30);
    expect(settled).toBe(false);
    e.clock.advance(1);
    expect(refusal(await held)).toMatchObject({
      kind: "away",
      data: { host: "local", state: "lost" },
    });
    expect(refusal(await waiting)).toMatchObject({ kind: "away" });
    await gone([first]);
    expect(await view(h)).toMatchObject({ state: "lost", reason: "timeout" });
    expect(refusal(await h.call("project.list", {})).kind).toBe("away");
    e.clock.advance(500);
    await connected(h);
    expect(result(await h.call("project.list", {}))).toEqual({ projects: [] });
  });

  it("at most 32 calls wait behind the one in flight", async () => {
    const e = env();
    const h = open(e);
    await connected(h);
    const calls = [h.call("project.list", { hold: true })];
    for (let i = 0; i < 33; i += 1) calls.push(h.call("project.list", {}));
    const overflow = await calls[33]!;
    expect(refusal(overflow)).toEqual({ kind: "invalid", message: "Too many pending requests." });
    await until(() => expect(methods(e).length).toBe(2));
    await quiet();
    expect(methods(e)).toEqual(["hello", "project.list"]);
    e.clock.advance(35_000);
    const rest = await Promise.all(calls.slice(0, 33));
    expect(rest.map((r) => refusal(r).kind)).toEqual(Array(33).fill("away"));
  });

  it("an away host answers at once and writes nothing to the child", async () => {
    const e = env({ client: [{ exit: 2 }] });
    const h = open(e);
    await state(h, "local", "connecting", "waiting");
    const written = log(e).length;
    expect(refusal(await h.call("project.list", {}))).toMatchObject({
      kind: "away",
      data: { host: "local", state: "connecting" },
    });
    expect(log(e).length).toBe(written);
  });

  it("validates before anything is sent", async () => {
    const e = env();
    const h = open(e);
    await connected(h);
    const bad: Array<[unknown, unknown, unknown?]> = [
      ["Project.list", {}],
      ["project.list", []],
      ["project.list", {}, { host: "h-fedcba9876543210" }],
      ["project.list", {}, { extra: true }],
      ["shutdown", {}],
      ["nothing.here", {}],
    ];
    const kinds = await Promise.all(
      bad.map(async ([m, p, o]) => refusal(await h.call(m, p, o)).kind),
    );
    expect(kinds).toEqual([
      "invalid",
      "invalid",
      "not_found",
      "invalid",
      "unsupported",
      "unsupported",
    ]);
    expect(methods(e)).toEqual(["hello"]);
  });

  it("never throws, whatever the renderer sends", async () => {
    const e = env();
    const h = open(e);
    const odd: Array<[unknown, unknown]> = [
      [undefined, undefined],
      [null, null],
      [{}, []],
      ["hosts.seen", { host: "local", run: "r", seq: Infinity }],
    ];
    for (const [method, params] of odd) expect((await h.call(method, params)).ok).toBe(false);
  });
});

describe("a write whose reply is lost", () => {
  it("is stored, survives a manager restart, and is sent first and once", async () => {
    const e = env({ client: [{ dropReply: true }] });
    const first = open(e);
    await connected(first);
    const reply = await first.call("project.edit", edit("c-1"));
    expect(refusal(reply)).toMatchObject({
      kind: "away",
      data: { host: "local", state: "lost", uncertain: { method: "project.edit", key: "c-1" } },
    });
    // Stored before it was written: the file holds the exact request.
    const saved = savedState(e);
    expect(saved.uncertain.local).toMatchObject({
      method: "project.edit",
      key: "c-1",
      params: edit("c-1"),
    });
    expect((await view(first)).uncertain).toMatchObject({ method: "project.edit", key: "c-1" });
    await first.close();
    expect(methods(e)).toEqual(["hello", "project.edit"]);

    // A new manager, as after an app restart. The host answers normally now.
    const e2 = restarted(e, { client: [{}] });
    const second = open(e2);
    await connected(second);
    await until(async () => expect((await view(second)).reconciled).not.toBeNull());
    expect((await view(second)).reconciled).toMatchObject({
      method: "project.edit",
      key: "c-1",
      outcome: "applied",
      kind: null,
    });
    expect((await view(second)).uncertain).toBeNull();
    expect(savedState(e).uncertain).toEqual({});
    expect(result(await second.call("project.list", {}))).toEqual({ projects: [] });

    const lines = log(e);
    expect(lines.map((l) => (JSON.parse(l) as { method: string }).method)).toEqual([
      "hello",
      "project.edit",
      "hello",
      "project.edit",
      "project.list",
    ]);
    // The same bytes, with the same id.
    expect(lines[3]).toBe(lines[1]);
    const done = JSON.parse(readFileSync(join(e.root, "standin-state.json"), "utf8")) as {
      revision: number;
    };
    expect(done.revision).toBe(1);
    // Once: after the answer a reconnect repeats nothing.
    e2.clock.advance(35_000);
    await quiet();
    expect(methods(e).filter((m) => m === "project.edit").length).toBe(2);
  });

  it("the repeat can be refused, and the reason is kept (stale)", async () => {
    const e = env({ client: [{ dropReply: true }, {}] });
    const h = open(e);
    await connected(h);
    expect(refusal(await h.call("project.edit", edit("c-9"))).kind).toBe("away");
    // Behind the host's back the change is forgotten and the revision moved on.
    writeFileSync(join(e.root, "standin-state.json"), JSON.stringify({ revision: 5, changes: {} }));
    await until(() => expect(e.clock.nextDelay()).toBe(500));
    e.clock.advance(500);
    await until(async () => expect((await view(h)).reconciled).not.toBeNull());
    expect((await view(h)).reconciled).toMatchObject({
      outcome: "refused",
      kind: "stale",
      key: "c-9",
    });
    expect(savedState(e).uncertain).toEqual({});
  });

  it("an unpaired host's uncertain write is dropped", async () => {
    const e = env({
      client: (args) =>
        args.includes("--link") ? { key: REMOTE_KEY, dropReply: true } : { key: LOCAL_KEY },
      pair: {},
    });
    const remote = addProfile(e);
    const h = open(e);
    await connected(h, remote.ref);
    expect(refusal(await h.call("project.edit", edit("c-4"), { host: remote.ref })).kind).toBe(
      "away",
    );
    expect(savedState(e).uncertain[remote.ref]).toBeDefined();
    expect(result(await h.call("hosts.unpair", { host: remote.ref }))).toEqual({
      removed: remote.ref,
    });
    expect(savedState(e).uncertain).toEqual({});
    expect((await views(h)).hosts.map((v) => v.ref)).toEqual(["local"]);
  });

  it("a write that cannot be stored is not sent", async () => {
    const e = env();
    mkdirSync(join(e.dir, "data"));
    const h = open(e);
    await connected(h);
    chmodSync(join(e.dir, "data"), 0o500);
    let ignored = false;
    try {
      writeFileSync(join(e.dir, "data", "probe"), "x");
      ignored = true;
    } catch {
      // The folder is read only, as intended.
    }
    if (ignored) return; // running as a user for whom permissions mean nothing
    expect(refusal(await h.call("project.edit", edit("c-5"))).kind).toBe("internal");
    expect(methods(e)).toEqual(["hello"]);
    expect(result(await h.call("project.list", {}))).toEqual({ projects: [] });
    // seen still works in memory.
    expect(result(await h.call("hosts.seen", { host: "local", run: "r-1", seq: 4 }))).toEqual({
      seq: 4,
      previous: null,
    });
  });
});

describe("remote.json", () => {
  it("is written to a temporary file in its folder and renamed, with mode 0600 on Unix, and holds the documented fields", async () => {
    const e = env();
    const h = open(e);
    await connected(h);
    result(await h.call("hosts.seen", { host: "local", run: "r-1", seq: 7 }));
    result(await h.call("hosts.select", { host: "local" }));
    const saved = savedState(e);
    expect(Object.keys(saved).sort()).toEqual([
      "confirmed",
      "current",
      "hosts",
      "seen",
      "uncertain",
      "version",
    ]);
    expect(saved).toMatchObject({
      version: 1,
      current: "local",
      hosts: { local: { autoConnect: true } },
      seen: { "local/r-1": 7 },
      confirmed: {},
      uncertain: {},
    });
    expect(readdirSync(join(e.dir, "data"))).toEqual(["remote.json"]);
    if (process.platform !== "win32") expect(statSync(e.file).mode & 0o777).toBe(0o600);
    expect(readFileSync(e.file, "utf8")).not.toContain(LOCAL_KEY);
  });

  it("a damaged file is set aside and the manager starts with defaults", async () => {
    const e = env();
    mkdirSync(join(e.dir, "data"));
    writeFileSync(e.file, '{"version":1,"current":"local","hosts":"broken"');
    const h = open(e);
    await connected(h);
    expect((await views(h)).current).toBe("local");
    expect(readFileSync(e.file + ".damaged", "utf8")).toContain('"hosts":"broken"');
    result(await h.call("hosts.seen", { host: "local", run: "r-1", seq: 1 }));
    expect(savedState(e).seen).toEqual({ "local/r-1": 1 });
  });

  it("a file of the wrong shape is damaged too", async () => {
    const e = env();
    mkdirSync(join(e.dir, "data"));
    writeFileSync(
      e.file,
      JSON.stringify({
        version: 1,
        current: "local",
        hosts: {},
        seen: { "local/r": -4 },
        confirmed: {},
        uncertain: {},
      }),
    );
    const h = open(e);
    await connected(h);
    expect(existsSync(e.file + ".damaged")).toBe(true);
    expect(
      result<{ seq: number }>(await h.call("hosts.seen", { host: "local", run: "r" })).seq,
    ).toBe(0);
  });

  it("an oversized file is set aside without being read", async () => {
    const e = env();
    mkdirSync(join(e.dir, "data"));
    writeFileSync(e.file, "");
    truncateSync(e.file, L.MAX_STATE_BYTES + 1);
    const h = open(e);
    await connected(h);
    expect(statSync(e.file + ".damaged").size).toBe(L.MAX_STATE_BYTES + 1);
    // The manager then wrote a small new file of its own.
    expect(statSync(e.file).size).toBeLessThan(2000);
  });

  it("a folder that cannot be written does not stop the manager", async () => {
    const e = env();
    mkdirSync(join(e.dir, "data"));
    chmodSync(join(e.dir, "data"), 0o500);
    let writable = true;
    try {
      writeFileSync(join(e.dir, "data", "probe"), "x");
    } catch {
      writable = false;
    }
    const h = open(e);
    await connected(h);
    expect(result(await h.call("project.list", {}))).toEqual({ projects: [] });
    expect(
      result<{ seq: number }>(await h.call("hosts.seen", { host: "local", run: "r-1", seq: 3 }))
        .seq,
    ).toBe(3);
    if (!writable) expect(existsSync(e.file)).toBe(false);
  });

  it("current, autoConnect and seen are restored after a restart", async () => {
    const e = env({ client: keyed });
    const remote = addProfile(e);
    const h = open(e);
    await connected(h);
    await connected(h, remote.ref);
    result(await h.call("hosts.select", { host: remote.ref }));
    result(await h.call("hosts.disconnect", { host: "local" }));
    expect(
      result<{ seq: number }>(await h.call("hosts.seen", { host: remote.ref, run: "r-1", seq: 9 }))
        .seq,
    ).toBe(9);
    expect(result(await h.call("hosts.seen", { host: remote.ref, run: "r-1", seq: 7 }))).toEqual({
      seq: 9,
      previous: 9,
    });
    expect(
      result<{ seq: number }>(await h.call("hosts.seen", { host: remote.ref, run: "r-1", seq: 12 }))
        .seq,
    ).toBe(12);
    await h.close();

    const e2 = restarted(e, { client: keyed });
    const again = open(e2);
    await connected(again, remote.ref);
    const list = await views(again);
    expect(list.current).toBe(remote.ref);
    expect(list.hosts.find((v) => v.ref === "local")).toMatchObject({
      state: "idle",
      autoConnect: false,
    });
    expect(e2.sp.clients().length).toBe(1);
    expect(result(await again.call("hosts.seen", { host: remote.ref, run: "r-1" }))).toEqual({
      seq: 12,
      previous: 12,
    });
  });

  it("hosts.seen is a persisted maximum", async () => {
    const e = env();
    const h = open(e);
    const seen = async (seq?: number) =>
      result(
        await h.call(
          "hosts.seen",
          seq === undefined ? { host: "local", run: "r-7" } : { host: "local", run: "r-7", seq },
        ),
      );
    expect(await seen(9)).toEqual({ seq: 9, previous: null });
    expect(await seen(7)).toEqual({ seq: 9, previous: 9 });
    await h.close();
    const again = open(restarted(e));
    expect(result(await again.call("hosts.seen", { host: "local", run: "r-7" }))).toEqual({
      seq: 9,
      previous: 9,
    });
    expect(result(await again.call("hosts.seen", { host: "local", run: "r-7", seq: 12 }))).toEqual({
      seq: 12,
      previous: 9,
    });
  });
});

describe("dispatch confirmation", () => {
  const start = (provider: string, model: string | null = null) => ({
    project: "p-1",
    command: "cmd-1",
    base: 3,
    implementation: { provider, model },
    regression: { provider: "codex", model: null },
  });
  it("asks when the destination differs, sends with confirm, stores it and asks again only on a change", async () => {
    const e = env();
    const h = open(e);
    await connected(h);
    const fp = fingerprintOf(LOCAL_KEY).fingerprint;
    const destination = { host: fp, targets: ["claude/opus-4", "codex"] };
    expect(result(await h.call("hosts.destination", { project: "p-1" }))).toEqual({
      confirmed: null,
    });
    const first = refusal(await h.call("run.start", start("claude", "opus-4")));
    expect(first).toMatchObject({ kind: "unconfirmed", data: { destination, previous: null } });
    expect(methods(e)).toEqual(["hello"]);
    expect(
      result(await h.call("run.start", start("claude", "opus-4"), { confirm: destination })),
    ).toEqual({
      run: "cmd-1",
    });
    expect(result(await h.call("hosts.destination", { project: "p-1" }))).toEqual({
      confirmed: destination,
    });
    expect(savedState(e).confirmed).toEqual({ "p-1": destination });
    expect(result(await h.call("run.start", start("claude", "opus-4")))).toEqual({ run: "cmd-1" });
    const changed = refusal(await h.call("run.start", start("claude", "sonnet-4")));
    expect(changed).toMatchObject({
      kind: "unconfirmed",
      data: {
        previous: destination,
        destination: { host: fp, targets: ["claude/sonnet-4", "codex"] },
      },
    });
    // The old confirmation is not replaced by a refused call.
    expect(result(await h.call("hosts.destination", { project: "p-1" }))).toEqual({
      confirmed: destination,
    });
    expect(methods(e).filter((m) => m === "run.start").length).toBe(2);
  });

  it("the confirmed destination survives a restart", async () => {
    const e = env();
    const h = open(e);
    await connected(h);
    const destination = { host: fingerprintOf(LOCAL_KEY).fingerprint, targets: ["codex"] };
    const params = {
      project: "p-1",
      run: "r-1",
      command: "c-1",
      task: "regression",
      assignment: { provider: "codex", model: null },
      expect: "x",
    };
    expect(refusal(await h.call("run.assign", params)).kind).toBe("unconfirmed");
    result(await h.call("run.assign", params, { confirm: destination }));
    await h.close();
    const again = open(restarted(e));
    await connected(again);
    expect(result(await again.call("run.assign", { ...params, command: "c-2" }))).toEqual({
      run: "c-2",
    });
  });
});

describe("pairing", () => {
  it("pairBegin runs pair code with exactly the documented arguments", async () => {
    const e = env({ pair: {} });
    const h = open(e);
    const code = result(await h.call("hosts.pairBegin", { name: "Desk", address: "100.64.0.9" }));
    expect(code).toEqual({
      code: "lemonc1" + "ab".repeat(42),
      fingerprint: "AAAA-BBBB-CCCC-DDDD",
      address: "100.64.0.9",
      port: 47100,
    });
    const pair = e.sp.calls.filter((c) => c.args[0] === "pair");
    expect(pair.map((c) => c.args)).toEqual([
      ["pair", "code", "--root", e.root, "--address", "100.64.0.9", "--port", "47100", "--json"],
    ]);
    expect(pair[0]?.options).toMatchObject({ windowsHide: true, shell: false });
    result(await h.call("hosts.pairBegin", { name: "Other", address: "192.168.1.4", port: 47105 }));
    expect(e.sp.calls.filter((c) => c.args[0] === "pair")[1]?.args).toEqual([
      "pair",
      "code",
      "--root",
      e.root,
      "--address",
      "192.168.1.4",
      "--port",
      "47105",
      "--json",
    ]);
  });

  it("pairBegin takes the lowest free port and refuses names, addresses and ports it must not use", async () => {
    const e = env({ client: [{ key: REMOTE_KEY }], pair: {} });
    const remote = addProfile(e, REMOTE_KEY, "Desk", 47100);
    const h = open(e);
    await connected(h, remote.ref);
    result(await h.call("hosts.pairBegin", { name: "Lap", address: "127.0.0.1" }));
    expect(e.sp.calls.filter((c) => c.args[0] === "pair")[0]?.args).toContain("47101");
    const attempts: Array<Record<string, unknown>> = [
      { name: "desk", address: "127.0.0.1" },
      { name: "this computer", address: "127.0.0.1" },
      { name: "Lap", address: "10.9.9.9" },
      { name: "Lap", address: "127.0.0.1", port: 47100 },
    ];
    for (const params of attempts)
      expect(refusal(await h.call("hosts.pairBegin", params)).kind).toBe("invalid");
    expect(e.sp.calls.filter((c) => c.args[0] === "pair").length).toBe(1);
    expect(result<{ addresses: string[] }>(await h.call("hosts.addresses", {})).addresses).toEqual([
      "100.64.0.9",
      "192.168.1.4",
      "127.0.0.1",
    ]);
  });

  it("pairFinish runs pair add --expect host --json with the code as one argument, then connects the new host", async () => {
    const e = env({ client: keyed, pair: { pair: { key: REMOTE_KEY } } });
    const h = open(e);
    await connected(h);
    expect(
      refusal(
        await h.call("hosts.pairFinish", { name: "Desk", code: "lemonh1 ab12; touch /tmp/x" }),
      ).kind,
    ).toBe("invalid");
    expect(e.sp.calls.filter((c) => c.args[0] === "pair").length).toBe(0);
    const pasted = "lemonh1 ab12-cd34\n56ef";
    const paired = result<HostView>(
      await h.call("hosts.pairFinish", { name: " Desk ", code: pasted }),
    );
    const { ref, fingerprint } = fingerprintOf(REMOTE_KEY);
    expect(paired).toMatchObject({ ref, label: "Desk", fingerprint, local: false });
    expect(e.sp.calls.filter((c) => c.args[0] === "pair").map((c) => c.args)).toEqual([
      [
        "pair",
        "add",
        "--root",
        e.root,
        "--name",
        "Desk",
        "--code",
        pasted,
        "--expect",
        "host",
        "--json",
      ],
    ]);
    await connected(h, ref);
    expect(e.sp.clients().some((c) => c.args.at(-1) === join(e.root, "hosts", ref + ".json"))).toBe(
      true,
    );
    // Pair again with --replace passes the flag, and a host that is already listed starts over.
    result(await h.call("hosts.pairFinish", { name: "Desk", code: pasted, replace: true }));
    expect(e.sp.calls.filter((c) => c.args[0] === "pair")[1]?.args).toEqual([
      "pair",
      "add",
      "--root",
      e.root,
      "--name",
      "Desk",
      "--code",
      pasted,
      "--expect",
      "host",
      "--replace",
      "--json",
    ]);
    await connected(h, ref);
    expect((await views(h)).hosts.length).toBe(2);
  });

  describe("pair again with a new key", () => {
    // The stand-in's `pair add` writes the new profile, as lemon-host does. lemon-host --replace
    // also removes the old file of that label after the new one is written; the test does that.
    const NEW_KEY = "33".repeat(32);
    async function pairedAgain(replace: boolean) {
      const e = env({
        client: (args) => ({
          key: !args.includes("--link")
            ? LOCAL_KEY
            : args.at(-1)?.includes(fingerprintOf(NEW_KEY).ref)
              ? NEW_KEY
              : REMOTE_KEY,
        }),
        pair: { pair: { key: NEW_KEY } },
      });
      const old = addProfile(e, REMOTE_KEY, "Desk");
      const h = open(e);
      await connected(h, old.ref);
      result(await h.call("hosts.select", { host: old.ref }));
      unlinkSync(join(e.root, "hosts", old.ref + ".json"));
      const { ref } = fingerprintOf(NEW_KEY);
      const paired = result<HostView>(
        await h.call("hosts.pairFinish", {
          name: "Desk",
          code: "lemonh1 ab12",
          ...(replace ? { replace: true } : {}),
        }),
      );
      return { h, e, old, ref, paired };
    }

    it("keeps the label and the current host: the renewed host takes the place of the old one", async () => {
      const { h, ref, old, paired } = await pairedAgain(true);
      expect(paired).toMatchObject({ ref, label: "Desk", local: false });
      const list = await views(h);
      expect(list.hosts.map((v) => v.ref)).toEqual(["local", ref]);
      expect(list.hosts.some((v) => v.ref === old.ref)).toBe(false);
      expect(list.current).toBe(ref);
    });

    it("leaves the current host alone when it was another host that was replaced or added", async () => {
      const { h, ref, old } = await pairedAgain(false);
      // Without --replace the manager does not know that the new host renews the current one.
      const list = await views(h);
      expect(list.hosts.map((v) => v.ref)).toEqual(["local", ref]);
      expect(list.hosts.some((v) => v.ref === old.ref)).toBe(false);
      expect(list.current).toBe("local");
    });
  });

  it("a failed pair add returns its sentence with kind invalid and changes nothing", async () => {
    const e = env({
      pair: {
        pair: { exit: 1, stderr: "LEMON host: The pairing code has a typo. Copy it again." },
      },
    });
    const h = open(e);
    await connected(h);
    expect(
      refusal(await h.call("hosts.pairFinish", { name: "Desk", code: "lemonh1 abcd" })),
    ).toEqual({
      kind: "invalid",
      message: "The pairing code has a typo. Copy it again.",
    });
    expect((await views(h)).hosts.length).toBe(1);
  });

  it("unpair closes the child, runs pair remove with the ref and forgets the host", async () => {
    const e = env({
      client: (args) => ({ ...keyed(args), real: args.includes("--link") }),
      pair: {},
    });
    const remote = addProfile(e);
    const h = open(e);
    await connected(h, remote.ref);
    result(await h.call("hosts.select", { host: remote.ref }));
    result(await h.call("hosts.seen", { host: remote.ref, run: "r-1", seq: 3 }));
    const pid = e.sp.clients().find((c) => c.args.includes("--link"))?.pid;
    expect(result(await h.call("hosts.unpair", { host: remote.ref }))).toEqual({
      removed: remote.ref,
    });
    expect(e.sp.calls.filter((c) => c.args[0] === "pair").map((c) => c.args)).toEqual([
      ["pair", "remove", "--root", e.root, "--name", remote.ref, "--json"],
    ]);
    await gone([pid]);
    const list = await views(h);
    expect(list).toMatchObject({ current: "local" });
    expect(list.hosts.map((v) => v.ref)).toEqual(["local"]);
    expect(savedState(e).seen).toEqual({});
    expect(refusal(await h.call("hosts.connect", { host: remote.ref })).kind).toBe("not_found");
    expect(refusal(await h.call("hosts.unpair", { host: "local" })).kind).toBe("invalid");
  });
});

describe("hosts", () => {
  it("disconnect closes the child and keeps autoConnect off, connect starts it again", async () => {
    const e = env({ client: [{ real: true }, {}] });
    const h = open(e);
    await connected(h);
    const pid = e.sp.clients()[0]?.pid;
    const off = result<HostView>(await h.call("hosts.disconnect", { host: "local" }));
    expect(off).toMatchObject({ state: "idle", autoConnect: false });
    await gone([pid]);
    expect(refusal(await h.call("project.list", {})).kind).toBe("away");
    expect(savedState(e).hosts.local).toEqual({ autoConnect: false });
    expect(result<HostView>(await h.call("hosts.connect", { host: "local" }))).toMatchObject({
      state: "connecting",
      autoConnect: true,
    });
    await connected(h);
    expect(e.sp.clients().length).toBe(2);
  });

  it("a damaged or foreign profile is refused (setup) without a child, and at most 8 hosts are kept", async () => {
    const e = env();
    mkdirSync(join(e.root, "hosts"));
    writeFileSync(join(e.root, "hosts", "h-0000000000000000.json"), "{not json");
    writeFileSync(
      join(e.root, "hosts", "h-fedcba9876543210.json"),
      JSON.stringify({
        name: "X",
        client: "127.0.0.1",
        host: "127.0.0.1",
        port: 47100,
        peerKey: REMOTE_KEY,
      }),
    );
    for (let i = 1; i <= 7; i += 1) addProfile(e, i.toString(16).repeat(64), "Host " + i);
    const h = open(e);
    const list = (await views(h)).hosts;
    expect(list.length).toBe(1 + 8);
    const broken = list.filter((v) => v.state === "refused");
    expect(broken.length).toBeGreaterThanOrEqual(1);
    for (const v of broken) expect(v).toMatchObject({ reason: "setup", label: v.ref });
    await until(() => expect(e.sp.clients().length).toBe(8 + 1 - broken.length));
    for (const v of broken) {
      expect(e.sp.clients().some((c) => c.args.at(-1)?.endsWith(v.ref + ".json"))).toBe(false);
    }
  });

  it("a call with options.host reaches that host and the others are untouched", async () => {
    const e = env({ client: keyed });
    const remote = addProfile(e);
    const h = open(e);
    await connected(h);
    await connected(h, remote.ref);
    result(await h.call("project.list", {}, { host: remote.ref }));
    expect(log(e).filter((l) => l.includes("project.list")).length).toBe(1);
    result(await h.call("hosts.select", { host: remote.ref }));
    result(await h.call("project.list", {}));
    expect(log(e).filter((l) => l.includes("project.list")).length).toBe(2);
    expect(refusal(await h.call("hosts.select", { host: "h-fedcba9876543210" })).kind).toBe(
      "not_found",
    );
  });
});

describe("close", () => {
  it("ends every child, leaves the local serve alone and leaves nothing running", async () => {
    const e = env({
      identity: { real: true },
      client: (args) => ({ ...keyed(args), real: true }),
    });
    const remote = addProfile(e);
    const h = open(e);
    await connected(h);
    await connected(h, remote.ref);
    const pids = e.sp.calls.map((c) => c.pid);
    expect(pids.length).toBe(3);
    // The check: signal 0 reaches a live process and fails with ESRCH once it is gone.
    expect(e.sp.clients().map((c) => alive(c.pid))).toEqual([true, true]);
    await h.close();
    expect(e.sp.clients().map((c) => alive(c.pid))).toEqual([false, false]);
    await gone(pids);
    expect(e.serves).not.toHaveBeenCalled();
    // The manager stays quiet afterwards and answers away.
    e.clock.advance(600_000);
    expect(e.sp.clients().length).toBe(2);
    expect(refusal(await h.call("project.list", {})).kind).toBe("away");
    expect(savedState(e).hosts.local).toEqual({ autoConnect: true });
  });

  it("a child that ignores a closed stdin is killed after 1.5 s", async () => {
    const e = env({ client: [{ ignoreStdin: true, real: true }] });
    const h = open(e);
    await connected(h);
    const pid = e.sp.clients()[0]?.pid;
    let done = false;
    const closing = h.close().then(() => (done = true));
    await quiet(100);
    expect(done).toBe(false);
    e.clock.advance(1499);
    await quiet(50);
    expect(done).toBe(false);
    e.clock.advance(1);
    await closing;
    await gone([pid]);
  });

  it("closing before anything is spawned starts no child", async () => {
    const e = env();
    const h = open(e);
    await h.close();
    e.clock.advance(600_000);
    await quiet();
    expect(e.sp.clients().length).toBe(0);
  });
});
