// The remote tests of docs/remote.md, section 8 (R1, R3 to R12), with the real lemonade-host binary.
// Every root is a fresh temporary folder inside the user profile and every listener is on
// loopback. Every host these tests start has LEMON_EXTERNAL_PROVIDERS=off (tests/host.mjs), so no
// test calls a model, and no run here names a provider other than local. The time limits are the
// ones of the table. Helpers: tests/remote/.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:net";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Connection, applyEvents } from "./remote-drive.mjs";
import { RemoteClient } from "./remote/client.mjs";
import { Relay } from "./remote/relay.mjs";
import { createRun, eventsAfter } from "./remote/runs.mjs";
import {
  LOOPBACK,
  binary,
  childEnv,
  cli,
  fingerprintOf,
  freePort,
  freePorts,
  identity,
  links,
  pair,
  pairJson,
  pairRoots,
  refOf,
  scratch,
  serve,
  stateOf,
  status,
  stop,
  stopQuietly,
  waitFor,
} from "./remote/tools.mjs";
import { profile } from "./host.mjs";

const SENTENCE = {
  waiting: "Timed out waiting for the paired host",
  key: "Peer authentication failed",
  address: "The listen address is not on this computer",
  taken: "Another program on this computer uses the port of this link",
  noHost: "No LEMON host runs for this root",
  dropped: "The connection dropped",
  notFound: "No paired device has that name.",
  notRunning: "The LEMON host is not running.",
};

/**
 * A fresh folder, the hosts and clients started in it, and one cleanup that runs in a safe order:
 * clients are killed, what `onClose` registered is closed, hosts are stopped, and only then is the
 * folder removed (a running host keeps its files open).
 */
function fixture(t, label) {
  const dir = scratch("remote-" + label);
  const started = [];
  const clients = [];
  const closers = [];
  t.after(async () => {
    await Promise.all(clients.map((client) => client.kill()));
    for (const close of closers) await close();
    await Promise.all(started.map(stopQuietly));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return {
    dir,
    onClose: (close) => closers.push(close),
    async serve(root, link, env) {
      const server = await serve(root, link, env);
      started.push(server);
      return server;
    },
    client(root, options) {
      const client = new RemoteClient(root, options);
      clients.push(client);
      return client;
    },
  };
}

async function ends(process) {
  if (process.exitCode === null && !process.signalCode) await once(process, "exit");
}

/**
 * A client that ends says only its sentence on stderr, with its exit code. Its stdout holds replies
 * to requests it was given and nothing else.
 */
function sentenceOnly(client, result, code, sentence) {
  const strays = client.stdout
    .split("\n")
    .filter((line) => line !== "" && JSON.parse(line).jsonrpc !== "2.0");
  assert.deepEqual(
    [result.code, strays, client.stderr],
    [code, [], sentence + "\n"],
    "exit code, stdout and stderr of " + client.args.join(" ").replace(/--root \S+/, "--root R"),
  );
}

/** Every file below a folder, as absolute path and path relative to it. */
function filesBelow(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

const privateOf = (root, ...parts) =>
  readFileSync(join(root, ...parts, "identity", "peer.key")).subarray(0, 32);

// R1
test("pairing codes connect two roots without moving a key", async (t) => {
  const { dir, serve: serveHost, client, onClose } = fixture(t, "r1");
  const p = await pairRoots(dir);
  const server = await serveHost(p.hostRoot);
  // The same connection three ways: by label (ignoring case), by ref, and by the profile file.
  for (const options of [
    { host: p.hostLabel.toUpperCase() },
    { host: p.hostRef },
    { link: p.hostProfile },
  ]) {
    const remote = client(p.clientRoot, options);
    const hello = await remote.rpc("hello");
    assert.equal(hello.remote, true);
    assert.equal(hello.protocol, 1);
    assert.equal(hello.host, p.hostKey, "the host proved the key that was pinned");
    assert.equal((await remote.close()).code, 0, "stdin closed is exit 0");
    assert.equal(remote.stderr, "");
  }
  // The profiles hold the other side's public key, and nothing outside identity/ holds a private one.
  // A running host keeps its lock file open, so the roots are read after it has stopped.
  await server.stop();
  const peer = JSON.parse(readFileSync(join(p.hostRoot, "peers", p.clientRef + ".json"), "utf8"));
  assert.equal(peer.peerKey, p.clientKey);
  const host = JSON.parse(readFileSync(p.hostProfile, "utf8"));
  assert.equal(host.peerKey, p.hostKey);
  assert.equal(refOf("h", host.peerKey), p.hostRef);
  assert.equal(fingerprintOf(host.peerKey), p.hostFingerprint);
  const secrets = [
    privateOf(p.hostRoot),
    privateOf(p.clientRoot),
    privateOf(p.hostRoot, "local"),
    privateOf(p.clientRoot, "local"),
  ];
  assert.equal(new Set(secrets.map((key) => key.toString("hex"))).size, 4);
  const spellings = secrets.flatMap((key) => [
    key,
    Buffer.from(key.toString("hex")),
    Buffer.from(key.toString("hex").toUpperCase()),
    Buffer.from(key.toString("base64")),
  ]);
  let scanned = 0;
  for (const root of [p.hostRoot, p.clientRoot]) {
    for (const file of filesBelow(root)) {
      if (file.slice(root.length).split(sep).includes("identity")) continue;
      scanned += 1;
      const bytes = readFileSync(file);
      for (const secret of spellings) {
        assert.equal(
          bytes.includes(secret),
          false,
          "a private key is in " + file.slice(root.length),
        );
      }
    }
  }
  assert.ok(scanned >= 2, "the profiles and the host's files were scanned");
});

// R3
test("one host serves local and two remote clients at once", async (t) => {
  const { dir, serve: serveHost, client, onClose } = fixture(t, "r3");
  const [portA, portB] = await freePorts(2);
  const hostRoot = join(dir, "desktop");
  const a = await pairRoots(dir, { client: "laptop-a", hostRoot, port: portA });
  const b = await pairRoots(dir, { client: "laptop-b", hostRoot, port: portB });
  assert.equal(a.hostKey, b.hostKey);
  const server = await serveHost(hostRoot);
  const remoteA = client(a.clientRoot, { host: a.hostLabel });
  const remoteB = client(b.clientRoot, { host: b.hostLabel });
  const [local, first, second] = await Promise.all([
    server.client.rpc("hello"),
    remoteA.rpc("hello"),
    remoteB.rpc("hello"),
  ]);
  assert.equal(local.remote, false);
  for (const hello of [first, second]) {
    assert.equal(hello.remote, true);
    assert.equal(hello.host, a.hostKey);
  }
  assert.deepEqual(
    (await links(server)).map((link) => [link.label, link.peer, link.state]),
    [
      ["laptop-a", a.clientRef, "connected"],
      ["laptop-b", b.clientRef, "connected"],
    ],
  );
  // Each channel is its own task: all three keep answering together.
  const again = await Promise.all([
    server.client.rpc("host.status"),
    remoteA.rpc("host.status"),
    remoteB.rpc("host.status"),
  ]);
  assert.deepEqual(
    again.map((answer) => answer.links.length),
    [2, 0, 0],
  );
});

// R4
test("host restart redials paired clients", async (t) => {
  const { dir, serve: serveHost, client, onClose } = fixture(t, "r4");
  const p = await pairRoots(dir);
  const first = await serveHost(p.hostRoot);
  const before = client(p.clientRoot, { host: p.hostLabel });
  const started = (await before.rpc("hello")).started;
  assert.equal(started, first.hello.started);
  // The host dies without a goodbye. A client that waits for it is started, and the host comes back.
  first.process.kill("SIGKILL");
  await ends(first.process);
  await first.client.close();
  await before.kill();
  const waiting = client(p.clientRoot, { host: p.hostLabel });
  const restartedAt = Date.now();
  await serveHost(p.hostRoot);
  const hello = await waiting.rpc("hello");
  assert.ok(Date.now() - restartedAt < 20000, "the waiting client connected within 20 s");
  assert.equal(hello.remote, true);
  assert.equal(hello.host, p.hostKey);
  assert.ok(hello.started > started, "started changed");
});

// R5
test("silent loss is superseded", async (t) => {
  const { dir, serve: serveHost, client, onClose } = fixture(t, "r5");
  const [relayPort, clientPort] = await freePorts(2);
  const p = await pairRoots(dir, { port: relayPort });
  // The host dials the relay. The client listens behind it, so its profile names the real port.
  const file = JSON.parse(readFileSync(p.hostProfile, "utf8"));
  writeFileSync(p.hostProfile, JSON.stringify({ ...file, port: clientPort }), { mode: 0o600 });
  const relay = await Relay.start(clientPort, { port: relayPort });
  onClose(() => relay.close());
  const server = await serveHost(p.hostRoot);
  const old = client(p.clientRoot, { host: p.hostLabel });
  assert.equal((await old.rpc("hello")).remote, true);
  assert.equal(await stateOf(server, p.clientRef), "connected");
  // The path goes silent, and nobody on either end is told. The old client's process is cleaned up.
  relay.freeze();
  await old.kill();
  assert.equal(
    await stateOf(server, p.clientRef),
    "connected",
    "the host still believes in the channel",
  );
  const fresh = client(p.clientRoot, { host: p.hostLabel });
  const at = Date.now();
  const hello = await fresh.rpc("hello");
  const took = Date.now() - at;
  assert.equal(hello.remote, true);
  assert.ok(took < 15000, "hello took " + took + " ms, which is not within 15 s");
  assert.equal(await stateOf(server, p.clientRef), "connected");
  const log = readFileSync(join(p.hostRoot, "logs", "link.log"), "utf8");
  assert.match(log, new RegExp(` ${p.clientRef} superseded`), "the log names the new handshake");
});

// R6
test("changed host key is refused", async (t) => {
  const { dir, serve: serveHost, client, onClose } = fixture(t, "r6");
  const p = await pairRoots(dir);
  const first = await serveHost(p.hostRoot);
  const before = client(p.clientRoot, { host: p.hostLabel });
  assert.equal((await before.rpc("hello")).host, p.hostKey);
  await before.close();
  await first.stop();
  // A rotation changes the host's key. The client still pins the old one.
  const rotated = pairJson(p.hostRoot, "rotate");
  assert.notEqual(rotated.fingerprint, p.hostFingerprint);
  assert.notEqual(identity(p.hostRoot), p.hostKey);
  const second = await serveHost(p.hostRoot);
  const refused = client(p.clientRoot, { host: p.hostLabel });
  const at = Date.now();
  const result = await refused.ended(25000);
  assert.ok(Date.now() - at < 25000);
  sentenceOnly(refused, result, 3, SENTENCE.key);
  await waitFor(async () => (await stateOf(second, p.clientRef)) === "refused", {
    timeout: 10000,
    what: "the host to show the client as refused",
  });
});

// R7
test("unpair stops dialing", async (t) => {
  const { dir, serve: serveHost, client, onClose } = fixture(t, "r7");
  const p = await pairRoots(dir);
  const server = await serveHost(p.hostRoot);
  const connected = client(p.clientRoot, { host: p.hostLabel });
  await connected.rpc("hello");
  assert.equal(await stateOf(server, p.clientRef), "connected");
  const removed = pairJson(p.hostRoot, "remove", "--name", p.clientLabel);
  assert.equal(removed.removed, p.clientRef);
  const at = Date.now();
  await waitFor(async () => (await links(server)).length === 0, {
    timeout: 6000,
    every: 100,
    what: "the host to drop the unpaired client",
  });
  assert.ok(Date.now() - at <= 6000, "the channel closed within 6 s");
  // The client sees it on its next request.
  await assert.rejects(connected.rpc("hello"));
  sentenceOnly(connected, await connected.exit, 6, SENTENCE.dropped);
  // Nobody dials it again: a new client waits its 18 s and gives up.
  const next = client(p.clientRoot, { host: p.hostLabel });
  sentenceOnly(next, await next.ended(25000), 2, SENTENCE.waiting);
  assert.deepEqual(await links(server), []);
});

// R8
test("remote has exactly the protocol 1 and remote methods", async (t) => {
  const { dir, serve: serveHost, client, onClose } = fixture(t, "r8");
  const p = await pairRoots(dir);
  const server = await serveHost(p.hostRoot);
  const remote = client(p.clientRoot, { host: p.hostLabel });
  const hello = await remote.rpc("hello");
  assert.equal(hello.remote, true);
  assert.ok(!hello.methods.includes("shutdown"));
  assert.deepEqual(hello.methods, [...hello.methods].sort());
  assert.ok(hello.methods.includes("host.status") && hello.methods.includes("run.events"));
  // docs/extension.md section 15.3: a remote connection lists every local method except shutdown
  // and the methods that are never remote.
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
    "app.empty",
    "app.joins",
    "app.open",
    "app.settings",
    "app.stop",
    "app.storage",
    "call.event",
    "call.forget",
    "call.list",
    "call.open",
    "git.init",
    "git.look",
    "pair.cancel",
    "pair.join",
    "pair.list",
    "pair.offer",
    "pair.reachable",
    "pair.remove",
    "plan.report",
    "plan.set",
    "rule.add",
  ];
  assert.ok(server.hello.methods.includes("journal.status"));
  for (const method of NEVER_REMOTE) assert.ok(server.hello.methods.includes(method), method);
  assert.deepEqual(
    hello.methods,
    server.hello.methods.filter((method) => !NEVER_REMOTE.includes(method)),
    "exactly the local methods without shutdown and the local-only methods of section 15.3",
  );
  assert.ok(server.hello.methods.includes("shutdown"));
  await assert.rejects(remote.rpc("shutdown"), (error) => {
    assert.equal(error.kind, "unsupported");
    assert.match(error.message, /^Unsupported/);
    return true;
  });
  await assert.rejects(remote.rpc("shell"), (error) => error.kind === "unsupported");
  assert.equal(typeof (await remote.rpc("journal.status")).seq, "number");
  for (const method of NEVER_REMOTE.filter((m) => m !== "shutdown")) {
    // A remote channel answers 20 requests per second (docs/remote.md).
    await delay(50);
    await assert.rejects(remote.rpc(method, {}), (error) => error.kind === "unsupported", method);
  }
  const state = await remote.rpc("host.status");
  assert.deepEqual(state.links, []);
  assert.equal(typeof state.activeRuns, "number");
  assert.equal((await server.client.rpc("host.status")).links.length, 1);
  assert.equal((await server.client.rpc("hello")).host, p.hostKey, "the host is untouched");
});

// R9
test("lost write reply is repeated and applies once", async (t) => {
  const { dir, serve: serveHost, client, onClose } = fixture(t, "r9");
  const [relayPort, clientPort] = await freePorts(2);
  const p = await pairRoots(dir, { port: relayPort });
  const file = JSON.parse(readFileSync(p.hostProfile, "utf8"));
  writeFileSync(p.hostProfile, JSON.stringify({ ...file, port: clientPort }), { mode: 0o600 });
  const relay = await Relay.start(clientPort, { port: relayPort });
  onClose(() => relay.close());
  const server = await serveHost(p.hostRoot);
  const created = await server.client.rpc("project.create", {
    template: "frame-lab",
    name: "",
    goal: "",
  });
  const project = created.blueprint.id;
  const base = created.blueprint.revision;
  const line = RemoteClient.line(
    "project.edit",
    {
      project,
      base,
      change: "lost-reply-1",
      edit: { op: "move", positions: [{ id: "pair", x: 41, y: 42 }] },
      instruction: false,
    },
    "lost-reply-request-1",
  );
  const first = client(p.clientRoot, { host: p.hostLabel });
  await first.rpc("hello");
  // Requests get through, and no answer comes back. The client dies before the reply.
  relay.dropReplies();
  const lost = first.send(line).then(
    () => assert.fail("the reply must not arrive"),
    () => "lost",
  );
  await waitFor(
    async () =>
      (await server.client.rpc("project.open", { project })).blueprint.revision === base + 1,
    { what: "the host to apply the write" },
  );
  await first.kill();
  assert.equal(await lost, "lost");
  // The same line again, byte for byte, through a new client.
  const second = client(p.clientRoot, { host: p.hostLabel });
  const repeated = await second.send(line);
  assert.equal(repeated.blueprint.revision, base + 1);
  assert.equal(repeated.change.id, "lost-reply-1");
  assert.deepEqual(await second.send(line), repeated, "a third time gives the stored result again");
  const open = await server.client.rpc("project.open", { project });
  assert.equal(open.blueprint.revision, base + 1, "the revision moved once");
  assert.equal(open.blueprint.nodes.find((node) => node.id === "pair").x, 41);
  const history = await server.client.rpc("project.history", { project, limit: 10 });
  assert.deepEqual(
    history.changes.map((change) => change.id),
    ["lost-reply-1"],
    "one history entry",
  );
});

// R10
test("detach and reattach returns missed events and the result", async (t) => {
  const { dir, serve: serveHost, client, onClose } = fixture(t, "r10");
  const p = await pairRoots(dir);
  // Every stand-in worker waits 4 s before it replies, so the run outlives the first client.
  const server = await serveHost(p.hostRoot, undefined, { LEMON_STAND_IN_HOLD_MS: "4000" });
  const local = (method, params) => server.client.rpc(method, params);
  const first = client(p.clientRoot, { host: p.hostLabel });
  const call = (method, params) => first.rpc(method, params);
  const { project, run, view } = await createRun(call);
  assert.equal(view.run.state, "running");
  const seen = await eventsAfter(call, project, run, 0);
  const last = seen.events.at(-1).seq;
  assert.ok(last >= 3, "the run has events before the detach");
  assert.deepEqual(
    seen.events.map((event) => event.seq),
    seen.events.map((_, index) => index + 1),
  );
  assert.equal((await call("run.show", { project, run })).run.state, "running");
  // Detach. The run goes on in the host, and the client is gone while it finishes.
  assert.equal((await first.close()).code, 0);
  await waitFor(async () => (await local("run.show", { project, run })).run.state === "verified", {
    timeout: 30000,
    every: 100,
    what: "the run to finish while no client is attached",
  });
  assert.equal(await stateOf(server, p.clientRef), "away");
  // Reattach and read after the last seq.
  const second = client(p.clientRoot, { host: p.hostLabel });
  const callAgain = (method, params) => second.rpc(method, params);
  const missed = await eventsAfter(callAgain, project, run, last);
  assert.ok(missed.events.length > 0, "events were missed while away");
  missed.events.forEach((event, index) => {
    assert.equal(event.seq, last + 1 + index, "the seqs continue without a gap or a repeat");
  });
  const whole = await eventsAfter(local, project, run, 0);
  assert.deepEqual([...seen.events, ...missed.events], whole.events);
  assert.equal(missed.last, whole.last);
  const result = await callAgain("run.show", { project, run });
  assert.equal(result.run.state, "verified");
  assert.equal(result.run.passed, true);
  assert.equal(result.run.lastSeq, whole.last);
  assert.equal(result.verification.passed, true);
});

// R13
test("a remote client pauses, resumes and cancels a run", async (t) => {
  const { dir, serve: serveHost, client } = fixture(t, "r13");
  const p = await pairRoots(dir);
  // Every stand-in worker waits 3 s, so the pause and the cancel arrive while the workers run.
  const server = await serveHost(p.hostRoot, undefined, { LEMON_STAND_IN_HOLD_MS: "3000" });
  const local = (method, params) => server.client.rpc(method, params);
  const remote = client(p.clientRoot, { host: p.hostLabel });
  const call = (method, params) => remote.rpc(method, params);
  const refused = async (promise, kind) => {
    const error = await promise.then(
      () => null,
      (e) => e,
    );
    assert.equal(error?.kind, kind);
  };
  const until = async (project, run, state) => {
    let view;
    await waitFor(
      async () => {
        view = await call("run.show", { project, run });
        return view.run.state === state;
      },
      { timeout: 30000, every: 100, what: "the run to be " + state },
    );
    return view;
  };
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  // Pause: the workers that run finish, nothing new starts, and the host itself says the same.
  // A pause that arrives before a worker has started holds the run with nothing launched. This
  // test is about the other case, so it waits for both worker processes first.
  const bothRun = async (made) => {
    let view;
    await waitFor(
      async () => {
        view = await call("run.show", { project: made.project, run: made.run });
        return view.attempts.filter((a) => a.state === "running" && a.pid).length === 2;
      },
      { timeout: 20000, every: 50, what: "two running workers" },
    );
    return view;
  };
  const one = await createRun(call);
  assert.equal(one.view.run.state, "running");
  await bothRun(one);
  const pausing = await call("run.pause", { project: one.project, run: one.run, command: "p-1" });
  assert.equal(pausing.run.hold, true);
  const paused = await until(one.project, one.run, "paused");
  assert.equal(paused.join.accepted, true);
  assert.equal(paused.verification, null);
  await delay(300);
  const held = await local("run.show", { project: one.project, run: one.run });
  assert.equal(held.run.state, "paused");
  assert.equal(held.verification, null, "nothing new starts while the run is held");
  await refused(
    call("run.approve", { project: one.project, run: one.run, command: "a-0" }),
    "invalid",
  );
  // The reply of the pause was lost: the same command returns the stored reply.
  assert.deepEqual(
    await call("run.pause", { project: one.project, run: one.run, command: "p-1" }),
    pausing,
  );
  // Resume: verification runs and the run is verified.
  await call("run.resume", { project: one.project, run: one.run, command: "r-1" });
  const verified = await until(one.project, one.run, "verified");
  assert.equal(verified.run.passed, true);
  const seen = await eventsAfter(call, one.project, one.run, 0);
  assert.deepEqual(
    seen.events.map((event) => event.seq),
    seen.events.map((_, index) => index + 1),
  );
  assert.deepEqual(seen, await eventsAfter(local, one.project, one.run, 0));

  // Cancel: the worker processes end on the host, and nothing of the run can be applied.
  const two = await createRun(call);
  const running = await bothRun(two);
  const pids = running.attempts.map((attempt) => attempt.pid);
  assert.equal(pids.length, 2);
  assert.ok(pids.every(alive));
  const asked = Date.now();
  const cancelling = await call("run.cancel", {
    project: two.project,
    run: two.run,
    command: "c-1",
  });
  assert.ok(["cancelling", "cancelled"].includes(cancelling.run.state));
  const cancelled = await until(two.project, two.run, "cancelled");
  assert.ok(Date.now() - asked < 10000, "the cancel is confirmed before the workers would end");
  assert.ok(cancelled.attempts.every((a) => a.state === "cancelled" && a.result === null));
  await waitFor(() => !pids.some(alive), {
    timeout: 10000,
    every: 100,
    what: "the worker processes to end",
  });
  assert.equal((await local("host.status", {})).activeRuns, 0);
  assert.deepEqual(
    await call("run.cancel", { project: two.project, run: two.run, command: "c-1" }),
    cancelling,
  );
  await refused(
    call("run.approve", { project: two.project, run: two.run, command: "a-1" }),
    "invalid",
  );
  await refused(
    call("run.resume", { project: two.project, run: two.run, command: "r-2" }),
    "invalid",
  );
  assert.deepEqual(
    (await call("project.history", { project: two.project, limit: 10 })).changes,
    [],
  );
  assert.equal(
    (await call("project.open", { project: two.project, focus: two.focus })).blueprint.revision,
    two.created.blueprint.revision,
  );
});

// R11
test("client exit codes name the failure", async (t) => {
  const { dir, serve: serveHost, client, onClose } = fixture(t, "r11");
  const root = (name) => join(dir, name);
  const link = (name, fields) =>
    profile(join(dir, name + ".json"), {
      name,
      client: LOOPBACK,
      host: LOOPBACK,
      port: 0,
      peerKey: "",
      ...fields,
    });

  // 4: an address that is not on this computer, then a port that is already in use.
  const away = link("away", {
    client: "10.254.253.252",
    port: await freePort(),
    peerKey: identity(root("a")),
  });
  const noAddress = client(root("c-address"), { link: away });
  sentenceOnly(noAddress, await noAddress.ended(10000), 4, SENTENCE.address);
  const taken = await freePort();
  const holder = createServer();
  await new Promise((resolve) => holder.listen(taken, LOOPBACK, resolve));
  onClose(() => new Promise((resolve) => holder.close(resolve)));
  const busy = client(root("c-port"), {
    link: link("busy", { port: taken, peerKey: identity(root("b")) }),
  });
  sentenceOnly(busy, await busy.ended(10000), 4, SENTENCE.taken);

  // 3: the host dials, and the client pins another key than the host's.
  const port = await freePort();
  const hostRoot = root("host");
  const clientRoot = root("c-key");
  const server = await serveHost(
    hostRoot,
    link("host-side", { port, peerKey: identity(clientRoot) }),
  );
  const wrong = client(clientRoot, {
    link: link("wrong", { port, peerKey: identity(root("other")) }),
  });
  sentenceOnly(wrong, await wrong.ended(25000), 3, SENTENCE.key);

  // 6: connected to the local host, which then dies.
  const local = client(hostRoot);
  assert.equal((await local.rpc("hello")).remote, false);
  server.process.kill("SIGKILL");
  await ends(server.process);
  await assert.rejects(local.rpc("hello"));
  sentenceOnly(local, await local.exit, 6, SENTENCE.dropped);

  // 5: no host runs for the root (a plain client, which is what the app starts first).
  const nobody = client(hostRoot);
  sentenceOnly(nobody, await nobody.ended(10000), 5, SENTENCE.noHost);

  // 1: a name nobody has, a profile that does not exist, and two ways at once.
  const unknown = client(root("c-key"), { host: "nobody" });
  sentenceOnly(unknown, await unknown.ended(10000), 1, SENTENCE.notFound);
  const missing = client(root("c-key"), { link: join(dir, "missing.json") });
  const gone = await missing.ended(10000);
  assert.deepEqual([gone.code, missing.stdout], [1, ""]);
  assert.notEqual(missing.stderr, "");
  const both = client(root("c-key"), { host: "nobody", link: away });
  assert.deepEqual([(await both.ended(10000)).code, both.stdout], [1, ""]);

  // 2: a profile with a free port, which nobody dials for 18 s.
  const quiet = client(root("c-wait"), {
    link: link("quiet", { port: await freePort(), peerKey: identity(root("far")) }),
  });
  const at = Date.now();
  sentenceOnly(quiet, await quiet.ended(30000), 2, SENTENCE.waiting);
  assert.ok(Date.now() - at >= 17000, "the client listens for its 18 s window");
});

// R12
test("status prints links and runs", async (t) => {
  const { dir, serve: serveHost, client, onClose } = fixture(t, "r12");
  const p = await pairRoots(dir);
  const server = await serveHost(p.hostRoot, undefined, { LEMON_STAND_IN_HOLD_MS: "3000" });
  const local = (method, params) => server.client.rpc(method, params);
  const FP = "[0-9A-F]{4}(?:-[0-9A-F]{4}){3}";
  const TIME = "\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ";
  const hostLine = new RegExp(`^host ${FP} protocol 1 version \\S+ started ${TIME}$`);
  const clientLine = new RegExp(
    `^client ${p.clientLabel} ${p.clientRef} (connected|away|refused) since ${TIME}$`,
  );
  const runLine = /^run \S+ (\S+) seq (\d+)$/;

  // A client waits for the host: before it connects, the host shows it away.
  const idle = status(p.hostRoot);
  assert.equal(idle.code, 0, idle.err);
  assert.equal(idle.err, "");
  const idleLines = idle.out.trimEnd().split("\n");
  assert.equal(idleLines.length, 2);
  assert.match(idleLines[0], hostLine);
  assert.match(
    idleLines[1],
    new RegExp(`^client ${p.clientLabel} ${p.clientRef} away since ${TIME}$`),
  );

  const remote = client(p.clientRoot, { host: p.hostLabel });
  const call = (method, params) => remote.rpc(method, params);
  await remote.rpc("hello");
  const first = await createRun(call);
  await delay(30);
  const second = await createRun(call);
  const text = status(p.hostRoot);
  assert.equal(text.code, 0, text.err);
  assert.equal(text.err, "");
  const lines = text.out.trimEnd().split("\n");
  assert.equal(lines.length, 4, text.out);
  assert.match(lines[0], hostLine);
  assert.match(lines[1], clientLine);
  assert.match(lines[1], /connected since/);
  assert.match(lines[2], runLine);
  assert.match(lines[3], runLine);
  assert.equal(lines[2].split(" ")[1], second.run, "newest first");
  assert.equal(lines[3].split(" ")[1], first.run);
  assert.equal(lines[2].split(" ")[2], "running");
  // The numbers are the host's own.
  const view = await local("run.show", { project: second.project, run: second.run });
  assert.ok(Number(lines[2].split(" ")[4]) <= view.run.lastSeq);
  assert.ok(Number(lines[2].split(" ")[4]) >= second.view.run.lastSeq);
  assert.equal(
    lines[0].split(" ")[1],
    fingerprintOf(p.hostKey),
    "the host line names the host's fingerprint",
  );

  // --json is one line with the same facts.
  const json = status(p.hostRoot, "--json");
  assert.equal(json.code, 0, json.err);
  assert.match(json.out, /^[^\n]+\n$/);
  const one = JSON.parse(json.out);
  assert.deepEqual(Object.keys(one).sort(), ["clients", "host", "runs"]);
  assert.deepEqual(Object.keys(one.host).sort(), ["fingerprint", "protocol", "started", "version"]);
  assert.equal(one.host.fingerprint, p.hostFingerprint);
  assert.equal(one.host.protocol, 1);
  assert.equal(one.host.started, server.hello.started);
  assert.equal(one.clients.length, 1);
  assert.equal(one.clients[0].peer, p.clientRef);
  assert.equal(one.clients[0].state, "connected");
  assert.deepEqual(
    one.runs.map(({ project, run, state }) => ({ project, run, state })),
    [
      { project: second.project, run: second.run, state: "running" },
      { project: first.project, run: first.run, state: "running" },
    ],
  );
  assert.ok(one.runs.every((run) => Number.isInteger(run.seq)));

  // The client goes away; the runs finish; an approved run drops out of the list.
  assert.equal((await remote.close()).code, 0);
  await waitFor(() => status(p.hostRoot).out.includes(" away since "), {
    timeout: 8000,
    what: "status to show the client away",
  });
  for (const { project, run } of [first, second]) {
    await waitFor(
      async () => (await local("run.show", { project, run })).run.state === "verified",
      {
        timeout: 30000,
        every: 100,
        what: "a run to verify",
      },
    );
  }
  const done = JSON.parse(status(p.hostRoot, "--json").out);
  assert.deepEqual(
    done.runs.map((run) => run.state),
    ["verified", "verified"],
  );
  assert.equal(done.clients[0].state, "away");
  await local("run.approve", { project: first.project, run: first.run, command: "approve-r12" });
  const after = JSON.parse(status(p.hostRoot, "--json").out);
  assert.deepEqual(
    after.runs.map((run) => run.run),
    [second.run],
    "an approved run is not listed",
  );
  const last = status(p.hostRoot).out.trimEnd().split("\n");
  assert.equal(last.length, 3);
  assert.match(last[2], new RegExp(`^run ${second.run} verified seq \\d+$`));
});

test("status and stop without a host exit 5", async (t) => {
  const { dir, serve: serveHost, client, onClose } = fixture(t, "none");
  const root = join(dir, "never-started");
  for (const args of [["status"], ["status", "--json"], ["stop"]]) {
    const result = cli([...args, "--root", root]);
    assert.equal(result.code, 5, args.join(" "));
    if (args.includes("--json")) {
      assert.deepEqual(
        [result.out, result.err],
        [JSON.stringify({ error: SENTENCE.notRunning }) + "\n", ""],
      );
    } else {
      assert.deepEqual([result.out, result.err], ["", SENTENCE.notRunning + "\n"]);
    }
  }
  assert.equal(existsSync(root), false, "asking about a host that is not there creates nothing");
  for (const args of [
    ["status", "--bogus"],
    ["stop", "--json"],
    ["status", "extra"],
  ]) {
    const result = cli([...args, "--root", root]);
    assert.equal(result.code, 1, args.join(" "));
    assert.equal(result.out, "");
    assert.match(result.err, /^[A-Z][^\n]*\.\n$/);
  }
});

test("stop prints stopped once the host has released its lock", async (t) => {
  const { dir, serve: serveHost, client, onClose } = fixture(t, "stop");
  const p = await pairRoots(dir);
  const server = await serveHost(p.hostRoot);
  assert.equal(
    pair(p.hostRoot, "rotate").err,
    "Stop the LEMON host first.\n",
    "the owner holds the lock",
  );
  const result = stop(p.hostRoot);
  assert.deepEqual([result.code, result.out, result.err], [0, "stopped\n", ""]);
  // At that moment the lock is free. No waiting is needed before a rotation.
  const rotated = pair(p.hostRoot, "rotate");
  assert.equal(rotated.code, 0, rotated.err);
  await ends(server.process);
  assert.equal(stop(p.hostRoot).code, 5);
});

test("status --watch repeats every 2 s until the host stops", async (t) => {
  const { dir, serve: serveHost } = fixture(t, "watch");
  const p = await pairRoots(dir);
  await serveHost(p.hostRoot);
  const watch = spawn(binary, ["status", "--watch", "--json", "--root", p.hostRoot], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: childEnv(),
  });
  t.after(() => watch.kill("SIGKILL"));
  const seen = [];
  createInterface({ input: watch.stdout }).on("line", (line) => seen.push([Date.now(), line]));
  const exit = new Promise((resolve) => watch.once("close", (code) => resolve(code)));
  await waitFor(() => seen.length >= 3, { timeout: 15000, what: "three snapshots" });
  const gaps = [seen[1][0] - seen[0][0], seen[2][0] - seen[1][0]];
  for (const gap of gaps) assert.ok(gap >= 1500 && gap < 4000, "a snapshot every 2 s, not " + gap);
  for (const [, line] of seen) {
    const one = JSON.parse(line);
    assert.equal(one.host.fingerprint, p.hostFingerprint);
    assert.deepEqual(
      one.clients.map((client) => client.peer),
      [p.clientRef],
    );
  }
  // The host stops, and the watch ends with it: exit 0, nothing but snapshots on stdout.
  assert.equal(stop(p.hostRoot).out, "stopped\n");
  assert.equal(await exit, 0);
  assert.ok(seen.every(([, line]) => JSON.parse(line).host.protocol === 1));
});

// ------------------------------------------------------------------ the driver

const DRIVER = fileURLToPath(new URL("./remote-drive.mjs", import.meta.url));

/** Starts the driver as the procedure does: `node tests/remote-drive.mjs …`, one line at a time. */
function drive(args) {
  const child = spawn(process.execPath, [DRIVER, ...args], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: childEnv({ LEMON_TEST_HOST: binary }),
  });
  const run = { child, lines: [], stderr: "" };
  child.stderr.on("data", (data) => {
    run.stderr += data;
  });
  createInterface({ input: child.stdout }).on("line", (line) => run.lines.push(line));
  run.exit = new Promise((resolve) => child.once("close", (code) => resolve(code)));
  /** Waits for a line that matches, from the start of the output. */
  run.line = (pattern, timeout = 30000) =>
    waitFor(() => run.lines.find((line) => pattern.test(line)), {
      timeout,
      every: 50,
      what: `the driver to print ${pattern}`,
    });
  /** Waits for the end, at most `timeout` ms. */
  run.done = async (timeout = 60000) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), timeout);
    const code = await run.exit;
    clearTimeout(timer);
    return { code, lines: run.lines, stderr: run.stderr };
  };
  return run;
}

test("remote-drive lists its steps and refuses bad arguments", async () => {
  const help = await drive(["--help"]).done(20000);
  assert.equal(help.code, 0);
  const text = help.lines.join("\n");
  for (const word of [
    "start",
    "attach",
    "--follow",
    "--give-up",
    "--seconds",
    "--state",
    "--host",
  ]) {
    assert.ok(text.includes(word), word + " is in --help");
  }
  for (const line of ["CONNECTED", "RUN", "EVENTS", "LOST", "REFUSED", "RESULT"]) {
    assert.ok(text.includes(line), line + " is in --help");
  }
  for (const [args, sentence] of [
    [["attach", "--root", "R", "--host", "L"], "Option --state is required."],
    [
      ["start", "--root", "R", "--host", "L", "--state", "S", "--seconds", "601"],
      "Option --seconds takes a whole number from 1 to 600.",
    ],
    [
      ["attach", "--follow", "--root", "R", "--host", "L", "--state", "S", "--seconds", "5"],
      "Unknown option --seconds.",
    ],
    [["frobnicate"], "Use start or attach. --help lists the steps."],
  ]) {
    const refused = await drive(args).done(20000);
    assert.deepEqual(
      [refused.code, refused.lines, refused.stderr],
      [1, [], sentence + "\n"],
      args.join(" "),
    );
  }
});

/** A fake `lemonade-host client` that answers by a script. Nothing is spawned. */
function fakeChild(script) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.signals = [];
  child.kill = (signal) => {
    child.signals.push(signal);
    setImmediate(() => child.emit("close", null, signal));
    return true;
  };
  createInterface({ input: child.stdin }).on("line", (line) => {
    const request = JSON.parse(line);
    const result = script(request);
    if (result !== undefined) {
      child.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n");
    }
  });
  return child;
}

test("remote-drive kills a client that does not answer in time and starts the next one at once", async () => {
  const host = { ref: "h-0123456789abcdef", label: "desktop", key: "ab".repeat(32) };
  const hello = { protocol: 1, host: host.key, started: 111 };
  const children = [];
  const spawned = [];
  const out = [];
  const connection = new Connection({
    root: "R",
    host,
    out: (line) => out.push(line),
    timeout: 150,
    backoff: [60000],
    start: (args) => {
      spawned.push({ at: Date.now(), args });
      // The first client answers hello and then goes silent, as a stopped process does.
      const child = fakeChild((request) => (request.method === "hello" ? hello : undefined));
      children.push(child);
      return child;
    },
  });
  let answers = 0;
  const result = await connection.run(async (session) => {
    answers += 1;
    if (answers === 1) {
      await session.call("run.events", { after: 0 });
      assert.fail("a silent call must not return");
    }
    return "done";
  });
  assert.equal(result, "done");
  assert.deepEqual(children[0].signals, ["SIGKILL"], "the silent child was killed with SIGKILL");
  assert.equal(spawned.length, 2);
  assert.ok(
    spawned[1].at - spawned[0].at < 2000,
    "the next child started at once, not after the backoff",
  );
  assert.deepEqual(spawned[1].args, ["client", "--root", "R", "--host", host.ref]);
  assert.deepEqual(out, [
    `CONNECTED host=${host.ref} protocol=1 started=111`,
    "LOST timeout",
    `CONNECTED host=${host.ref} protocol=1 started=111`,
  ]);
});

test("remote-drive applies each event once and refetches after a gap", () => {
  const state = { seq: 3 };
  const batch = (...seqs) => seqs.map((seq) => ({ seq }));
  assert.deepEqual(applyEvents(state, batch(4, 4, 2, 6)), {
    first: 4,
    last: 4,
    new: 1,
    duplicates: 2,
    gap: true,
  });
  assert.equal(state.seq, 4, "6 was not applied");
  assert.deepEqual(applyEvents(state, batch(5, 6)), {
    first: 5,
    last: 6,
    new: 2,
    duplicates: 0,
    gap: false,
  });
  assert.equal(state.seq, 6);
  assert.deepEqual(applyEvents(state, []), {
    first: null,
    last: null,
    new: 0,
    duplicates: 0,
    gap: false,
  });
});

test("remote-drive runs the procedure on one machine against a loopback pair", async (t) => {
  const { dir, serve: serveHost } = fixture(t, "drive");
  const p = await pairRoots(dir);
  const state = join(dir, "state.json");
  const second = join(dir, "second.json");
  const hold = { LEMON_STAND_IN_HOLD_MS: "3000" };
  let server = await serveHost(p.hostRoot, undefined, hold);
  const local = (method, params) => server.client.rpc(method, params);
  const base = ["--root", p.clientRoot, "--host", p.hostLabel];
  const connected = (host, started) => `CONNECTED host=${host} protocol=1 started=${started}`;

  // Step 5: start prints CONNECTED and the run with its seq, and exits. The client is away at once.
  const started = await drive(["start", ...base, "--state", state, "--seconds", "90"]).done();
  assert.equal(started.code, 0, started.stderr);
  assert.equal(started.lines.length, 2, started.lines.join("\n"));
  assert.equal(started.lines[0], connected(p.hostRef, server.hello.started));
  const [, run, seq] = started.lines[1].match(/^RUN (\S+) SEQ (\d+)$/);
  const saved = JSON.parse(readFileSync(state, "utf8"));
  assert.deepEqual([saved.run, saved.seq], [run, Number(seq)], "the state file holds the seq");
  await waitFor(() => /client \S+ \S+ away /.test(status(p.hostRoot).out), {
    timeout: 10000,
    what: "the host to show the client away",
  });
  assert.ok(
    status(p.hostRoot).out.includes(`run ${run} running seq`),
    "the run goes on without a client",
  );

  // Step 7: the events that were missed, and the result.
  await waitFor(
    async () => (await local("run.show", { project: saved.project, run })).run.state === "verified",
    {
      timeout: 30000,
      every: 100,
      what: "the run to finish",
    },
  );
  const last = (await local("run.show", { project: saved.project, run })).run.lastSeq;
  const attached = await drive(["attach", ...base, "--state", state]).done();
  assert.equal(attached.code, 0, attached.stderr);
  assert.deepEqual(attached.lines, [
    connected(p.hostRef, server.hello.started),
    `EVENTS ${Number(seq) + 1}..${last} NEW ${last - Number(seq)} DUPLICATES 0 GAPS 0`,
    "RESULT verified",
  ]);
  assert.equal(JSON.parse(readFileSync(state, "utf8")).seq, last);
  // Run again: it resumes after the stored seq, with nothing to repeat.
  const again = await drive(["attach", ...base, "--state", state]).done();
  assert.deepEqual(again.lines.slice(1), [
    `EVENTS ${last + 1}..${last} NEW 0 DUPLICATES 0 GAPS 0`,
    "RESULT verified",
  ]);

  // Steps 8 to 10: follow a run through the loss of its host, then stop the follow and attach again.
  const begun = await drive(["start", ...base, "--state", second]).done();
  assert.equal(begun.code, 0, begun.stderr);
  const follow = drive(["attach", "--follow", ...base, "--state", second]);
  await follow.line(/^CONNECTED /);
  const before = server.hello.started;
  await server.stop();
  server = await serveHost(p.hostRoot, undefined, hold);
  assert.notEqual(server.hello.started, before);
  await follow.line(/^RESULT interrupted$/, 40000);
  const lines = follow.lines;
  const index = (pattern) => lines.findIndex((line) => pattern.test(line));
  assert.ok(index(/^LOST dropped$/) > 0, lines.join("\n"));
  assert.ok(
    index(new RegExp(`^CONNECTED host=${p.hostRef} protocol=1 started=${server.hello.started}$`)) >
      index(/^LOST /),
  );
  const ranges = lines.filter((line) => line.startsWith("EVENTS "));
  assert.ok(ranges.length > 0);
  for (const line of ranges) assert.match(line, / DUPLICATES 0 GAPS 0$/);
  follow.child.kill("SIGKILL");
  await follow.exit;
  const second_last = (
    await local("run.show", {
      project: JSON.parse(readFileSync(second, "utf8")).project,
      run: JSON.parse(readFileSync(second, "utf8")).run,
    })
  ).run.lastSeq;
  assert.equal(
    JSON.parse(readFileSync(second, "utf8")).seq,
    second_last,
    "the follow stored every seq",
  );
  const resumed = await drive(["attach", ...base, "--state", second]).done();
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.deepEqual(resumed.lines.slice(1), [
    `EVENTS ${second_last + 1}..${second_last} NEW 0 DUPLICATES 0 GAPS 0`,
    "RESULT interrupted",
  ]);

  // Step 11: the host's key changes. The driver is refused and does not retry. Pairing again with
  // --replace on both sides brings it back.
  await server.stop();
  const rotated = pairJson(p.hostRoot, "rotate");
  server = await serveHost(p.hostRoot, undefined, hold);
  const refused = await drive(["attach", ...base, "--state", state]).done();
  assert.deepEqual([refused.code, refused.lines], [3, ["REFUSED key"]]);
  await waitFor(async () => (await stateOf(server, p.clientRef)) === "refused", {
    timeout: 10000,
    what: "the host to show the client refused",
  });
  const code = pairJson(p.clientRoot, "code", "--address", LOOPBACK, "--port", String(p.port));
  const added = pairJson(
    p.hostRoot,
    "add",
    "--name",
    p.clientLabel,
    "--code",
    code.code,
    "--expect",
    "client",
    "--replace",
  );
  pairJson(
    p.clientRoot,
    "add",
    "--name",
    p.hostLabel,
    "--code",
    added.code,
    "--expect",
    "host",
    "--replace",
  );
  const newRef = refOf("h", identity(p.hostRoot));
  assert.notEqual(newRef, p.hostRef);
  assert.equal(rotated.fingerprint, fingerprintOf(identity(p.hostRoot)));
  // The host waits 60 s after a refused handshake, and a client listens for 18 s at a time, so a
  // few LOST waiting lines may come first. Then it connects to the host it paired again. The wait
  // for the end is therefore longer than those 60 s.
  const paired = await drive(["attach", ...base, "--state", state]).done(150000);
  assert.equal(paired.code, 0, paired.stderr);
  const at = paired.lines.findIndex((line) => line.startsWith("CONNECTED "));
  assert.ok(at >= 0, paired.lines.join(" | "));
  assert.ok(paired.lines.slice(0, at).every((line) => line === "LOST waiting"));
  assert.equal(paired.lines[at], connected(newRef, server.hello.started));
  assert.equal(paired.lines.at(-1), "RESULT verified");

  // Step 12: unpaired on the host. The driver prints only LOST waiting and exits 2.
  pairJson(p.hostRoot, "remove", "--name", p.clientLabel);
  await waitFor(() => JSON.parse(status(p.hostRoot, "--json").out).clients.length === 0, {
    timeout: 8000,
    what: "the host to list no client",
  });
  const given = await drive(["attach", ...base, "--state", state, "--give-up", "20"]).done(60000);
  assert.equal(given.code, 2, given.stderr);
  assert.ok(given.lines.length >= 1);
  assert.ok(
    given.lines.every((line) => line === "LOST waiting"),
    given.lines.join("\n"),
  );
});
