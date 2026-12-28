// The remote checks of docs/extension.md section 15.6 (RM1 to RM9, RM22 and RM23) and
// F29 (section 12.5: desktop's map is built on desktop), with the real lemonade-host binary and the
// client of tests/ext/remote (pair, link, watch), which came from the extension. Two roots are paired
// on loopback through its pairing calls. Every child has LEMON_EXTERNAL_PROVIDERS=off,
// HOME, TEMP and the config folders are temporary folders (support), the agents are the stand-ins
// of section 7.9, and no model or network service is called.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import {
  allEvents,
  cleanup,
  ensureHost,
  makeRepo,
  scratch,
  serve,
  waitFor,
} from "./support/index.mjs";
import * as pair from "./remote/pair.ts";
import { RemoteError, RemoteLink, memoryStore } from "./remote/link.ts";
import { RemoteWatch, memoryProgress } from "./remote/watch.ts";
import { REMOTE_METHODS } from "../../shared/host.ts";
import { standInAgents } from "./support/standin.mjs";
import { build } from "../e2e/played.mjs";
import { LOOPBACK, freePorts } from "../remote/tools.mjs";

// The children the client starts inherit this environment.
process.env.LEMON_EXTERNAL_PROVIDERS = "off";
const binary = ensureHost();

/** The methods section 15.3 names as never remote. */
const NEVER_REMOTE = [
  "shutdown",
  "journal.record",
  "journal.open",
  "journal.ingest",
  "mcp.call",
  "approval.request",
  "approval.wait",
  "approval.configure",
  "question.wait",
  "journal.map",
  "app.attach",
  "app.beat",
  "app.changes",
  "app.compare",
  "app.empty",
  "app.events",
  "app.open",
  "app.settings",
  "app.state",
  "app.stop",
  "app.storage",
  "app.words",
  "call.event",
  "call.forget",
  "call.list",
  "call.open",
  "check.command",
  "check.failed",
  "check.run",
  "check.stop",
  "plan.changes",
  "plan.list",
  "plan.report",
  "plan.set",
  "plan.show",
];

/** Less than desktop's 6 s handshake: the time a relay waits for the laptop's client to listen. */
const PATIENCE = 4000;

/**
 * A loopback relay between desktop's host and the laptop's client, for the checks that need a
 * network that misbehaves. Like the client it stands for, it listens only while no laptop-side
 * connection is open: desktop's dial while its channel is live (every 5 s, docs/remote.md section
 * 3) is refused at once, as the client's closed port refuses it, instead of being held until the
 * relay gives up, which desktop counts as a failed handshake and answers with 60 s of waiting.
 * `freeze()` silences every open connection in both directions and tells neither side that the
 * other closed; `dropReplies()` lets requests through and drops desktop's answers. Connections
 * made after either work normally.
 */
class Relay {
  constructor(target, port) {
    this.target = target;
    this.port = port;
    this.pairs = new Set();
    this.server = null;
    this.closed = false;
  }

  /** Listens when no laptop-side connection is open or being opened, and stops when one is. */
  update() {
    if (this.closed) return;
    const busy = [...this.pairs].some((pair) => !pair.upGone);
    if (busy && this.server) {
      this.server.close();
      this.server = null;
    } else if (!busy && !this.server) {
      const server = createServer((down) => this.#accept(down));
      this.server = server;
      server.once("error", () => {
        if (this.server !== server) return;
        this.server = null;
        setTimeout(() => this.update(), 50);
      });
      server.listen(this.port, LOOPBACK);
    }
  }

  async #accept(down) {
    const pair = { down, up: null, upGone: false, downGone: false, frozen: false, drop: false };
    this.pairs.add(pair);
    this.update();
    const queued = [];
    const settle = () => {
      if (pair.upGone && pair.downGone) this.pairs.delete(pair);
      this.update();
    };
    // `down` is desktop's connection and `up` the client's. What desktop writes is replies.
    down.on("data", (data) => {
      if (pair.frozen || pair.drop) return;
      if (pair.up) pair.up.write(data);
      else queued.push(data);
    });
    const downEnded = () => {
      if (pair.downGone) return;
      pair.downGone = true;
      if (!pair.frozen) pair.up?.destroy();
      settle();
    };
    down.on("close", downEnded);
    down.on("error", downEnded);
    const until = Date.now() + PATIENCE;
    while (!pair.downGone && !pair.up) {
      const up = await new Promise((resolve) => {
        const socket = createConnection({ host: LOOPBACK, port: this.target });
        socket.once("connect", () => resolve(socket));
        socket.once("error", () => resolve(null));
      });
      if (up) pair.up = up;
      else if (Date.now() >= until) break;
      else await delay(40);
    }
    if (!pair.up || pair.downGone) {
      pair.up?.destroy();
      pair.upGone = true;
      down.destroy();
      return settle();
    }
    const up = pair.up;
    up.setNoDelay(true);
    for (const data of queued) up.write(data);
    up.on("data", (data) => {
      if (!pair.frozen && !pair.downGone) down.write(data);
    });
    const upEnded = () => {
      if (pair.upGone) return;
      pair.upGone = true;
      // A frozen path tells desktop nothing: its channel stays open and silent.
      if (!pair.frozen) down.destroy();
      settle();
    };
    up.on("close", upEnded);
    up.on("error", upEnded);
  }

  freeze() {
    for (const pair of this.pairs) pair.frozen = true;
  }

  dropReplies() {
    for (const pair of this.pairs) pair.drop = true;
  }

  close() {
    this.closed = true;
    this.server?.close();
    this.server = null;
    for (const pair of this.pairs) {
      pair.down.destroy();
      pair.up?.destroy();
    }
    this.pairs.clear();
  }
}

/**
 * desktop and a laptop paired the way `lemon.pairDesktop` and `lemon.acceptLaptop` do it, desktop's
 * host running, and `connect()` for the extension's remote link from the laptop. With `relay`,
 * desktop dials a relay that forwards to the laptop's port (docs/remote.md R5).
 */
async function desktopAndLaptop(t, label, { relay = false, env = {} } = {}) {
  const links = [];
  const watches = [];
  let relayed = null;
  // Registered before cleanup: the laptop's children end before the folders are removed.
  t.after(async () => {
    for (const watch of watches) watch.stop();
    for (const link of links) await link.shutdown();
    relayed?.close();
  });
  const own = cleanup(t);
  const dir = own.dir(scratch("remote-" + label));
  const desktopRoot = join(dir, "desktop");
  const laptopRoot = join(dir, "laptop");
  const run = pair.hostRunner(binary);
  const [advertised, behind] = await freePorts(2);
  const code = await pair.pairCode(run, laptopRoot, LOOPBACK, advertised);
  const accepted = await pair.pairAdd(run, desktopRoot, {
    name: "laptop",
    code: code.code,
    expect: "client",
  });
  const joined = await pair.pairDesktop(run, laptopRoot, accepted.code);
  const profile = pair.desktopProfile(laptopRoot);
  assert.ok(profile, "the laptop's hosts/ holds a profile labeled desktop");
  if (relay) {
    const file = JSON.parse(readFileSync(profile.file, "utf8"));
    writeFileSync(profile.file, JSON.stringify({ ...file, port: behind }), { mode: 0o600 });
    relayed = new Relay(behind, advertised);
  }
  const server = own.host(await serve(desktopRoot, undefined, env));
  const connect = async (options = {}) => {
    const link = new RemoteLink({
      binary,
      root: laptopRoot,
      host: "desktop",
      peerKey: profile.peerKey,
      ...options,
    });
    links.push(link);
    link.start();
    // The relay listens once the laptop's client does: until then desktop's dials are refused.
    relayed?.update();
    await waitFor(() => link.state === "connected", {
      timeout: 30_000,
      label: "the link to desktop",
    });
    return link;
  };
  const watch = (link, options = {}) => {
    const w = new RemoteWatch({ link, store: memoryProgress(), ...options });
    watches.push(w);
    w.start();
    return w;
  };
  return {
    own,
    dir,
    desktopRoot,
    laptopRoot,
    run,
    code,
    accepted,
    joined,
    profile,
    server,
    relay: relayed,
    connect,
    watch,
    local: (method, params) => server.client.rpc(method, params),
  };
}

/** A remote call desktop refused: the kind it gave. */
async function refusal(promise) {
  const error = await promise.then(
    () => null,
    (e) => e,
  );
  assert.ok(error instanceof RemoteError, `a RemoteError, not ${error}`);
  return error;
}

async function pendingOf(call, session) {
  return waitFor(
    async () =>
      (await call("approval.list", { state: "pending" })).approvals.find(
        (a) => a.session === session,
      ),
    { timeout: 20_000, interval: 100, label: "the stand-in's approval" },
  );
}

async function processState(call, session) {
  return (await call("session.show", { session })).session.process?.state;
}

/** The link to drop on its own: a frozen relay leaves the call in flight until its 35 s. */
async function lost(link) {
  await waitFor(() => link.state === "lost", {
    timeout: 45_000,
    interval: 100,
    label: "the link to count as lost",
  });
}

test("RM1 the extension's pairing calls pair two roots and client --host desktop connects", async (t) => {
  const p = await desktopAndLaptop(t, "rm1");
  assert.equal(p.profile.name, "desktop");
  assert.equal(p.joined.role, "host");
  assert.equal(p.joined.label, "desktop");
  assert.equal(p.accepted.role, "client");
  assert.match(p.accepted.code, /^lemonh1/);
  assert.match(p.code.code, /^lemonc1/);
  const laptop = await pair.pairList(p.run, p.laptopRoot);
  const desktop = await pair.pairList(p.run, p.desktopRoot);
  assert.deepEqual(
    laptop.hosts.map((h) => h.label),
    ["desktop"],
  );
  assert.deepEqual(
    desktop.clients.map((c) => c.label),
    ["laptop"],
  );
  // Each side shows the other's fingerprint to compare.
  assert.equal(p.joined.fingerprint, desktop.self.fingerprint);
  assert.equal(p.accepted.fingerprint, laptop.self.fingerprint);
  assert.equal(p.code.fingerprint, laptop.self.fingerprint);
  // A refusal is the host's own sentence, shown as it is.
  const refused = await pair.pairDesktop(p.run, p.laptopRoot, "lemonh1zzz").then(
    () => null,
    (e) => e,
  );
  assert.ok(refused instanceof pair.PairError);
  assert.equal(refused.message, "The pairing code is incomplete. Copy all of it again.");
  const link = await p.connect();
  assert.equal(link.fingerprint, p.joined.fingerprint);
  assert.equal(link.ref, p.profile.ref);
  assert.equal(typeof (await link.call("journal.status", {})).seq, "number");
  assert.equal(typeof link.clockOffsetMs, "number");
  assert.ok(link.rttMs !== null && link.rttMs >= 0);
});

test("RM2 hello.methods of the remote link is the remote list of section 15.3", async (t) => {
  const p = await desktopAndLaptop(t, "rm2");
  const link = await p.connect();
  const methods = link.methods;
  assert.deepEqual(methods, [...methods].sort());
  for (const method of ["hello", "host.status", ...REMOTE_METHODS])
    assert.ok(methods.includes(method), `${method} is remote`);
  for (const method of NEVER_REMOTE)
    assert.ok(!methods.includes(method), `${method} is never remote`);
  assert.deepEqual(
    methods,
    p.server.hello.methods.filter((method) => !NEVER_REMOTE.includes(method)),
    "exactly the local methods without the never-remote methods",
  );
});

test("RM3 a remote journal.record, mcp.call and shutdown are unsupported", async (t) => {
  const p = await desktopAndLaptop(t, "rm3");
  const link = await p.connect();
  for (const method of ["journal.record", "mcp.call", "shutdown"]) {
    const error = await refusal(link.call(method, {}));
    assert.equal(error.kind, "unsupported", method);
    assert.equal(error.answered, true, `desktop refused ${method}`);
  }
  assert.equal(link.state, "connected");
  assert.equal(typeof (await p.local("hello")).host, "string", "desktop's host keeps running");
});

test("RM4 a remote journal.wait of 20000 ms answers within 1000 ms", async (t) => {
  const p = await desktopAndLaptop(t, "rm4");
  const link = await p.connect();
  const { seq } = await link.call("journal.status", {});
  const started = Date.now();
  const answer = await link.call("journal.wait", { after: seq, timeoutMs: 20_000 });
  const took = Date.now() - started;
  assert.deepEqual(answer.changed, []);
  assert.ok(took >= 900, `the wait took ${took} ms, so it did not wait`);
  assert.ok(took < 2500, `the wait took ${took} ms, not about 1000 ms`);
});

test("RM5 a stand-in session on desktop asks; approval.decide from the laptop lets it proceed", async (t) => {
  const agents = standInAgents();
  const p = await desktopAndLaptop(t, "rm5", { env: agents.env });
  p.own.dir(agents.dir);
  agents.scenario("codex", [
    { expect: "user" },
    { approve: {} },
    { write: { path: "approved.txt", text: "approved from the laptop\n" } },
    { result: "Done." },
  ]);
  const fixture = makeRepo();
  p.own.dir(fixture.dir);
  const workspace = await p.local("journal.open", { root: fixture.repo });
  const started = await p.local("session.start", {
    workspace: workspace.id,
    tool: "codex",
    mode: "direct",
    prompt: "Write approved.txt",
    tools: { edit: "ask", bash: "ask", web: "ask" },
    change: "rm5-start",
  });
  const link = await p.connect();
  const call = (method, params) => link.call(method, params);
  const approval = await pendingOf(call, started.session);
  assert.equal(approval.state, "pending");
  const decided = await call("approval.decide", {
    approval: approval.id,
    decision: "allow",
    change: "rm5-allow",
  });
  assert.equal(decided.state, "approved");
  await waitFor(async () => (await processState(p.local, started.session)) === "idle", {
    timeout: 20_000,
    label: "the stand-in to finish its turn",
  });
  assert.equal(
    readFileSync(join(fixture.repo, "approved.txt"), "utf8"),
    "approved from the laptop\n",
  );
  const shown = (await p.local("approval.list", {})).approvals.find((a) => a.id === approval.id);
  assert.equal(shown.state, "approved");
  assert.equal(link.uncertain, null, "the answered write is no longer uncertain");
});

test("RM6 session.start, session.send and session.stop from the laptop are delivered on desktop", async (t) => {
  const agents = standInAgents();
  const p = await desktopAndLaptop(t, "rm6", { env: agents.env });
  p.own.dir(agents.dir);
  agents.scenario("claude", [
    { expect: "user" },
    { result: "First done." },
    { expect: "user" },
    { write: { path: "second.txt", text: "sent from the laptop\n" } },
    { result: "Second done." },
  ]);
  const fixture = makeRepo();
  p.own.dir(fixture.dir);
  const workspace = await p.local("journal.open", { root: fixture.repo });
  const link = await p.connect();
  const call = (method, params) => link.call(method, params);
  const started = await call("session.start", {
    workspace: workspace.id,
    tool: "claude-code",
    mode: "direct",
    prompt: "Say hello",
    change: "rm6-start",
  });
  await waitFor(async () => (await processState(call, started.session)) === "idle", {
    timeout: 20_000,
    label: "the first turn",
  });
  const sent = await call("session.send", {
    session: started.session,
    text: "Now write second.txt",
    change: "rm6-send",
  });
  assert.equal(sent.session, started.session);
  assert.equal(sent.delivered, "turn");
  await waitFor(async () => (await processState(p.local, started.session)) === "idle", {
    timeout: 20_000,
    label: "the second turn on desktop",
  });
  assert.equal(readFileSync(join(fixture.repo, "second.txt"), "utf8"), "sent from the laptop\n");
  const stopped = await call("session.stop", { session: started.session, change: "rm6-stop" });
  assert.equal(stopped.id, started.session);
  await waitFor(
    async () =>
      (await p.local("session.show", { session: started.session })).session.state === "ended",
    { timeout: 20_000, label: "the session ended on desktop" },
  );
  const prompts = (await allEvents(p.server.client, workspace.id)).filter(
    (e) => e.session === started.session && e.kind === "prompt",
  );
  assert.deepEqual(
    prompts.map((e) => e.detail.text),
    ["Say hello", "Now write second.txt"],
  );
});

test("RM7 200 events with the link frozen after 50: the watch applies all once, in order", async (t) => {
  const p = await desktopAndLaptop(t, "rm7", { relay: true });
  const fixture = makeRepo({ "notes.txt": "0\n" });
  p.own.dir(fixture.dir);
  const workspace = await p.local("journal.open", { root: fixture.repo });
  let saves = 0;
  const save = () => {
    saves += 1;
    return p.local("journal.record", {
      source: "vscode",
      payload: { root: fixture.repo, path: "notes.txt", text: `${saves}\n` },
    });
  };
  const desktopEvents = async () => (await allEvents(p.server.client, workspace.id)).length;
  const link = await p.connect();
  const applied = [];
  const watch = p.watch(link, {
    onEvents: (id, events) => {
      if (id === workspace.id) applied.push(...events.map((e) => e.seq));
    },
  });
  while ((await desktopEvents()) < 50) await save();
  await waitFor(() => applied.length >= 50, { timeout: 20_000, label: "50 events on the laptop" });
  // The path goes silent; desktop goes on to 200 events.
  p.relay.freeze();
  while ((await desktopEvents()) < 200) await save();
  const all = (await allEvents(p.server.client, workspace.id)).map((e) => e.seq);
  assert.ok(all.length >= 200);
  await delay(1500);
  assert.ok(applied.length < all.length, "nothing arrives while the link is frozen");
  // The call in flight passes its 35 s, the link counts as lost and connects again.
  await lost(link);
  // lastOf at the drop: at least the newest event applied (journal.since's `last` can be higher).
  const beforeDrop = watch.highest();
  assert.ok(beforeDrop >= applied.at(-1));
  await waitFor(() => link.state === "connected", {
    timeout: 45_000,
    interval: 100,
    label: "the link back",
  });
  await waitFor(() => applied.length >= all.length && !watch.waiting, {
    timeout: 20_000,
    label: "every event on the laptop",
  });
  assert.deepEqual(applied, all, "every event once, in order, no gap");
  assert.equal(watch.received, all.length);
  await waitFor(() => watch.back !== null, { timeout: 5000, label: "the marker of the return" });
  assert.equal(watch.back.after, beforeDrop);
  assert.equal(
    watch.back.missed,
    all.filter((seq) => seq > beforeDrop).length,
    "the marker counts what came meanwhile",
  );
});

test("RM8 an approval.decide whose reply is dropped is replayed once after the reconnect and applied once", async (t) => {
  const agents = standInAgents();
  const p = await desktopAndLaptop(t, "rm8", { relay: true, env: agents.env });
  p.own.dir(agents.dir);
  const store = memoryStore();
  const link = await p.connect({ store });
  agents.scenario("codex", [
    { expect: "user" },
    { approve: {} },
    { run: "echo replayed > replayed.txt" },
    { result: "Done." },
  ]);
  const fixture = makeRepo();
  p.own.dir(fixture.dir);
  const workspace = await p.local("journal.open", { root: fixture.repo });
  const started = await p.local("session.start", {
    workspace: workspace.id,
    tool: "codex",
    mode: "direct",
    prompt: "Run it",
    change: "rm8-start",
  });
  const approval = await pendingOf((m, params) => link.call(m, params), started.session);
  // Requests get through; no answer comes back.
  p.relay.dropReplies();
  const params = { approval: approval.id, decision: "allow", change: "rm8-allow" };
  const first = link.call("approval.decide", params).then(
    () => null,
    (e) => e,
  );
  await waitFor(
    async () =>
      (await p.local("approval.list", {})).approvals.find((a) => a.id === approval.id)?.state ===
      "approved",
    { timeout: 10_000, label: "desktop to apply the decision" },
  );
  // Stored before it was sent, so that it outlives the window; told as uncertain only once the
  // link is gone (section 15.4).
  assert.deepEqual(store.get()?.params, params, "the write is stored while it is in flight");
  assert.equal(link.uncertain, null, "nothing is uncertain while the link is up");
  await lost(link);
  assert.deepEqual(link.uncertain?.params, params, "the write is uncertain after the drop");
  const error = await first;
  assert.equal(error.kind, "away");
  assert.deepEqual(error.data.uncertain, { method: "approval.decide", key: "rm8-allow" });
  // After the next hello the same request goes again, once, and desktop gives its stored result.
  await waitFor(() => link.reconciled !== null, {
    timeout: 45_000,
    interval: 100,
    label: "the replayed write",
  });
  assert.equal(link.state, "connected");
  assert.equal(link.reconciled.outcome, "applied");
  assert.equal(link.reconciled.key, "rm8-allow");
  assert.equal(link.uncertain, null);
  assert.equal(store.get(), null, "the answered write is no longer stored");
  await waitFor(async () => (await processState(p.local, started.session)) === "idle", {
    timeout: 20_000,
    label: "the stand-in to finish",
  });
  const shown = (await p.local("approval.list", {})).approvals.filter((a) => a.id === approval.id);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].state, "approved");
  // The stand-in received one answer to its request, and ran the command once.
  const answers = agents
    .log()
    .filter((entry) => entry.kind === "in")
    .map((entry) => {
      try {
        return JSON.parse(entry.data);
      } catch {
        return null;
      }
    })
    .filter((line) => line?.result?.decision !== undefined);
  assert.equal(answers.length, 1, "one decision reached the agent");
  assert.equal(readFileSync(join(fixture.repo, "replayed.txt"), "utf8").trim(), "replayed");
});

test("RM9 coderun.approve twice across a reconnect applies once", async (t) => {
  const agents = standInAgents();
  agents.scenario("claude", [
    { expect: "user" },
    { write: { path: "from-claude.txt", text: "written by the Claude Code stand-in\n" } },
    { result: "Done." },
  ]);
  const fixture = makeRepo();
  const gitconfig = join(fixture.dir, "gitconfig");
  writeFileSync(gitconfig, "");
  const p = await desktopAndLaptop(t, "rm9", {
    relay: true,
    env: { ...agents.env, GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1" },
  });
  p.own.dir(agents.dir);
  p.own.dir(fixture.dir);
  const link = await p.connect();
  const workspace = await p.local("journal.open", { root: fixture.repo });
  const call = (method, params) => link.call(method, params);
  const run = await call("coderun.start", {
    workspace: workspace.id,
    task: "Add one file.",
    agents: [{ tool: "claude-code" }],
    verify: "git --version",
    command: "rm9-start",
  });
  await waitFor(async () => (await call("coderun.show", { run: run.id })).state === "verified", {
    timeout: 90_000,
    interval: 250,
    label: "the Run verified",
  });
  const preview = await call("coderun.preview", { run: run.id });
  p.relay.dropReplies();
  const params = { run: run.id, digest: preview.digest, command: "rm9-approve-1" };
  const first = call("coderun.approve", params).then(
    () => null,
    (e) => e,
  );
  await lost(link);
  assert.equal((await first).kind, "away");
  await waitFor(() => link.reconciled !== null, {
    timeout: 45_000,
    interval: 100,
    label: "the replayed approve",
  });
  assert.equal(link.reconciled.outcome, "applied");
  // The person approves again after the reconnect: the stored result, nothing applied twice.
  const second = await call("coderun.approve", { ...params, command: "rm9-approve-2" });
  assert.equal(second.run.state, "approved");
  assert.deepEqual(second.files, ["from-claude.txt"]);
  assert.equal(
    readFileSync(join(fixture.repo, "from-claude.txt"), "utf8"),
    "written by the Claude Code stand-in\n",
  );
  const { events } = await p.local("coderun.events", { run: run.id, after: 0 });
  assert.equal(events.filter((e) => e.kind === "run.approved").length, 1);
  assert.equal(events.filter((e) => e.kind === "run.approving").length, 1);
  assert.ok(events.some((e) => e.kind === "run.applyRepeated"));
});

test("RM23 a folder only desktop has is asked of desktop, and its Run works in a worktree there", async (t) => {
  const agents = standInAgents();
  agents.scenario("codex", [
    { expect: "user" },
    { write: { path: "from-codex.txt", text: "written by the Codex stand-in\n" } },
    { result: "Done." },
  ]);
  const fixture = makeRepo();
  const gitconfig = join(fixture.dir, "gitconfig");
  writeFileSync(gitconfig, "");
  const env = { GIT_CONFIG_GLOBAL: gitconfig, GIT_CONFIG_NOSYSTEM: "1" };
  const git = (cwd, ...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...env } }).trim();
  const p = await desktopAndLaptop(t, "rm23", { env: { ...agents.env, ...env } });
  p.own.dir(agents.dir);
  p.own.dir(fixture.dir);
  const link = await p.connect();
  const ready = async (folder) => {
    const opened = await p.local("journal.open", { root: folder });
    const answer = await link.call("coderun.ready", { workspace: opened.id });
    return answer.ready ? "yes" : answer.refused.code;
  };

  // A folder of desktop, one below it, a linked worktree, and one without git.
  const below = join(fixture.repo, "packages", "cli");
  mkdirSync(below, { recursive: true });
  const linked = join(fixture.dir, "linked");
  git(fixture.repo, "worktree", "add", "-q", "--detach", linked);
  const plain = join(fixture.dir, "plain");
  mkdirSync(plain);
  for (const folder of [fixture.repo, below, linked]) assert.equal(await ready(folder), "yes");
  assert.equal(await ready(plain), "run.refused.notARepository");
  git(plain, "init", "-q");
  assert.equal(await ready(plain), "run.refused.noCommit");

  // The Run is desktop's: its worktree is below desktop's root, and only desktop lists it.
  const workspace = await p.local("journal.open", { root: below });
  const run = await link.call("coderun.start", {
    workspace: workspace.id,
    task: "Add one file.",
    agents: [{ tool: "codex" }],
    verify: "git --version",
    command: "rm23-start",
  });
  const show = () => link.call("coderun.show", { run: run.id });
  await waitFor(async () => (await show()).state === "verified", {
    timeout: 90_000,
    interval: 250,
    label: "the Run verified",
  });
  const [agent] = (await show()).agents;
  const inside = (root) => {
    const way = relative(realpathSync.native(root), realpathSync.native(agent.worktree));
    return !way.startsWith("..") && !isAbsolute(way);
  };
  assert.ok(inside(p.desktopRoot), `${agent.worktree} is in desktop's root`);
  assert.ok(!inside(p.laptopRoot), `${agent.worktree} is not in the laptop's root`);
  assert.ok(git(fixture.repo, "worktree", "list").includes(run.id), "a worktree of the checkout");
  assert.equal(
    readFileSync(join(agent.worktree, "from-codex.txt"), "utf8"),
    "written by the Codex stand-in\n",
  );
  const { runs } = await link.call("coderun.list", { workspace: workspace.id, limit: 50 });
  assert.deepEqual(
    runs.map(({ id }) => id),
    [run.id],
  );
  const { sessions } = await link.call("journal.sessions", { workspace: workspace.id, limit: 50 });
  assert.equal(sessions.find(({ id }) => id === agent.session)?.run, run.id);
});

// A desktop so busy that every git process takes a second: a git first on PATH that waits before it
// runs the real one (section 14.2).
test("RM22 a Run started on a busy desktop answers at once, and a link cut during the start leaves one Run", async (t) => {
  const agents = standInAgents();
  for (const tool of ["claude", "codex"])
    agents.scenario(tool, [
      { expect: "user" },
      { write: { path: `from-${tool}.txt`, text: "written by a stand-in\n" } },
      { result: "Done." },
    ]);
  const fixture = makeRepo();
  const gitconfig = join(fixture.dir, "gitconfig");
  writeFileSync(gitconfig, "");
  const slow = join(fixture.dir, "slow");
  mkdirSync(slow);
  if (process.platform === "win32") {
    const [real] = execFileSync("where.exe", ["git.exe"], { encoding: "utf8" }).split(/\r?\n/);
    build(
      join(slow, "git.exe"),
      `const { spawnSync } = require("node:child_process");
         Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
         const options = { stdio: "inherit", windowsHide: true };
         process.exit(spawnSync(${JSON.stringify(real)}, process.argv.slice(2), options).status ?? 1);`,
    );
  } else {
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const script = `#!/bin/sh\nsleep 1\nexec "${real}" "$@"\n`;
    writeFileSync(join(slow, "git"), script, { mode: 0o755 });
  }
  const p = await desktopAndLaptop(t, "rm22", {
    relay: true,
    env: {
      ...agents.env,
      GIT_CONFIG_GLOBAL: gitconfig,
      GIT_CONFIG_NOSYSTEM: "1",
      PATH: `${slow}${delimiter}${agents.env.PATH ?? process.env.PATH}`,
    },
  });
  p.own.dir(agents.dir);
  p.own.dir(fixture.dir);
  const link = await p.connect();
  const workspace = await p.local("journal.open", { root: fixture.repo });
  const start = (command) =>
    link.call("coderun.start", {
      workspace: workspace.id,
      task: "Add one file each.",
      agents: [{ tool: "claude-code" }, { tool: "codex" }],
      verify: "git --version",
      command,
    });
  const runs = async () =>
    (await p.local("coderun.list", { workspace: workspace.id, limit: 50 })).runs;
  const atWork = (id) =>
    waitFor(
      async () => {
        const run = await p.local("coderun.show", { run: id });
        assert.notEqual(run.state, "cancelled", run.notice?.text);
        return run.base.commit !== "" && run.agents.every((agent) => agent.session !== null);
      },
      { timeout: 90_000, interval: 250, label: "both agents at work" },
    );

  // The reply holds the Run in its first state; its base and its worktrees follow.
  const asked = Date.now();
  const first = await start("rm22-start-1");
  assert.ok(Date.now() - asked < 4000, `the start answered in ${Date.now() - asked} ms`);
  assert.equal(first.state, "running");
  assert.equal(first.base.commit, "", "it answers before git told it the base");
  await atWork(first.id);

  // The answer of the second start is lost with the link, in the middle of the start.
  p.relay.dropReplies();
  const second = start("rm22-start-2").then(
    () => null,
    (e) => e,
  );
  await lost(link);
  const error = await second;
  assert.equal(error.kind, "away");
  assert.deepEqual(error.data.uncertain, { method: "coderun.start", key: "rm22-start-2" });
  await waitFor(() => link.reconciled !== null, {
    timeout: 45_000,
    interval: 100,
    label: "the replayed start",
  });
  // The replay names the one Run the start made: the extension opens its tab by it.
  assert.equal(link.reconciled.outcome, "applied");
  assert.equal(link.reconciled.method, "coderun.start");
  const listed = await runs();
  assert.equal(listed.length, 2, "one Run for each of the two starts");
  const made = listed.find((run) => run.id !== first.id);
  assert.equal(link.reconciled.result.id, made.id);
  await atWork(made.id);
});

test("F29 the map of a workspace only desktop has is built on desktop and read remotely", async (t) => {
  const p = await desktopAndLaptop(t, "f29");
  const fixture = makeRepo({
    "package.json": '{ "name": "desktop-only", "type": "module" }\n',
    "src/cli.ts": 'import { add } from "./commands/add";\nadd(1);\n',
    "src/commands/add.ts":
      'import { save } from "../store/ledger";\nexport function add(n: number) {\n  save(n);\n}\n',
    "src/store/ledger.ts": "export function save(n: number) {\n  return n;\n}\n",
  });
  p.own.dir(fixture.dir);
  const workspace = await p.local("journal.open", { root: fixture.repo });
  const link = await p.connect();
  // The laptop has no copy: it asks desktop to index its own checkout.
  const refreshed = await link.call("flow.refresh", { workspace: workspace.id });
  assert.ok(refreshed.revision > 0);
  const remote = await link.call("flow.graph", { workspace: workspace.id, level: "module" });
  const local = await p.local("flow.graph", { workspace: workspace.id, level: "module" });
  assert.deepEqual(remote, local, "the laptop receives desktop's graph");
  assert.ok(remote.nodes.length >= 2, "desktop indexed its modules");
  assert.ok(
    remote.nodes.some((node) => node.path.startsWith("src/")),
    "the nodes are files of desktop's checkout",
  );
  assert.ok(!remote.indexing, "the index is complete");
});
