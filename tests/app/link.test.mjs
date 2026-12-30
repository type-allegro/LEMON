// The window's link to its host (docs/desktop.md sections 3 and 16.2), with the real host program.
// Hosts of another contract number are played by a script, because there is only one real one.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { basename, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { buildOf } from "../../desktop/host/install.ts";
import { HostLink } from "../../desktop/host/link.ts";
import { installedBinary } from "../../desktop/host/paths.ts";
import { playHost } from "../e2e/played.mjs";
import { standInAgents } from "../ext/support/standin.mjs";
import { hostProcesses } from "../win/processes.mjs";
import { placeOf } from "./stand-in-host.mjs";
import {
  Client,
  binary,
  calledNow,
  cleanup,
  ensureHost,
  hook,
  makeRepo,
  record,
  scratch,
  waitFor,
} from "./support.mjs";

// The hosts the link starts inherit this environment: no agent of this computer is started.
process.env.LEMON_EXTERNAL_PROVIDERS = "off";
ensureHost();
const VERSION = JSON.parse(readFileSync("package.json", "utf8")).version;
const windows = process.platform === "win32";
const unix = { skip: windows && "Windows has no modes of a folder and no signal that stops" };

const versionIn = (root) => readFileSync(join(root, "bin", "version"), "utf8").split("\n")[0];

/** Asks the host of `root` on a connection of its own. Null when none answers. */
async function ask(root, method, params = {}) {
  const client = new Client(root);
  try {
    return await client.rpc(method, params);
  } catch {
    return null;
  } finally {
    await client.close();
  }
}
const hello = (root) => ask(root, "hello");

/** The processes of the hosts a window started on `root`. */
const hostPids = async (root) =>
  (windows
    ? await hostProcesses()
    : execFileSync("ps", ["-eo", "pid=,args="], { encoding: "utf8" })
  )
    .split("\n")
    .filter((line) => line.replaceAll('"', "").includes(` serve --root ${root} --window on`))
    .map((line) => Number.parseInt(line, 10));

/** Whether a window is attached to the host: a beat of anybody else is refused. */
async function attached(root) {
  const client = new Client(root);
  try {
    await client.rpc("app.beat", { visible: true, focused: false, project: null });
    return false;
  } catch (error) {
    return /Another window is attached/.test(error.message);
  } finally {
    await client.close();
  }
}

/** A window's link on a data folder of its own. The test's end closes it and ends its host. */
function linkOn(t, { root, name = "data", ...options } = {}) {
  const clean = cleanup(t);
  const folder = root ?? join(clean.dir(scratch("link")), name);
  const seen = { states: [], news: [], lines: [] };
  const link = new HostLink({
    root: folder,
    version: VERSION,
    bundled: binary,
    log: (line) => seen.lines.push(line),
    onState: (state) => seen.states.push(state.state),
    onNews: ({ seq }) => void seen.news.push(seq),
    ...options,
  });
  clean.host({
    async stop() {
      await link.close();
      await ask(folder, "shutdown");
      await waitFor(async () => (await hello(folder)) === null, { label: "the host to end" });
    },
  });
  return { root: folder, link, ...seen };
}

test("a start installs the host, a second window uses the one that runs", async (t) => {
  const first = linkOn(t);
  await first.link.start();
  assert.deepEqual(first.link.current, { state: "ready", version: VERSION });
  assert.ok(existsSync(installedBinary(first.root, process.platform)));
  const { started } = await first.link.call("hello", {});
  const second = linkOn(t, { root: first.root });
  await second.link.start();
  assert.equal((await second.link.call("hello", {})).started, started);
});

test("closing leaves the host, which ends by itself 10 s later", async (t) => {
  const { root, link } = linkOn(t);
  await link.start();
  await waitFor(() => attached(root), { label: "the lease" });
  const { started } = await hello(root);
  await link.close();
  await assert.rejects(link.call("hello", {}), { name: "HostError" });
  await delay(5_000);
  assert.equal((await hello(root))?.started, started, "a window can come back for 10 s");
  await waitFor(async () => (await hello(root)) === null, { label: "the host to end" });
});

test("a data folder with spaces and Korean letters works", async (t) => {
  const { root, link } = linkOn(t, { name: "데이터 폴더 a" });
  await link.start();
  assert.equal(link.current.state, "ready");
  await waitFor(() => attached(root), { label: "the lease" });
});

test("two windows at the same moment end with one host", async (t) => {
  const first = linkOn(t);
  const second = linkOn(t, { root: first.root });
  await Promise.all([first.link.start(), second.link.start()]);
  const [one, two] = await Promise.all([first, second].map(({ link }) => link.call("hello", {})));
  assert.equal(one.started, two.started);
  assert.equal((await hostPids(first.root)).length, 1);
});

test("a change in the journal is told once", async (t) => {
  const { root, link, news } = linkOn(t);
  const { dir, repo } = makeRepo();
  cleanup(t).dir(dir);
  await link.start();
  await waitFor(() => news.length === 1, { label: "the first news" });
  const session = "news-session-0001";
  await link.call("call.open", { call: calledNow(root, session, repo) });
  await waitFor(() => news.length > 1, { label: "the news of the call" });
  const before = news.length;
  await record(root, hook(session, "UserPromptSubmit", repo, { prompt: "First" }));
  await waitFor(() => news.length > before, { label: "the news of what it did" });
  const { workspaces } = await link.call("journal.workspaces", {});
  assert.equal(workspaces.length, 1);
  assert.deepEqual(news, [...new Set(news)]);
});

test("a host that is stopped behind the window's back is started again", async (t) => {
  const { root, link, states } = linkOn(t);
  await link.start();
  const { started } = await link.call("hello", {});
  const client = new Client(root);
  await client.rpc("shutdown");
  await client.close();
  await waitFor(() => states.length >= 3, { label: "the host to come back" });
  assert.deepEqual(states, ["ready", "away", "ready"]);
  assert.notEqual((await link.call("hello", {})).started, started);
});

test("a host that is killed comes back at once, and the lease and the news with it", async (t) => {
  const { root, link, states, news } = linkOn(t);
  link.present({ visible: true, focused: true, project: null });
  await link.start();
  await waitFor(() => attached(root), { label: "the lease" });
  const [pid] = await hostPids(root);
  const told = news.length;
  const killed = performance.now();
  process.kill(pid, "SIGKILL");
  // What is asked while it is away is answered by the next one, or refused, and never lost.
  await waitFor(() => states.length === 3, { label: "the host to come back" });
  assert.ok(performance.now() - killed < 3_000, "at once");
  assert.deepEqual(states, ["ready", "away", "ready"]);
  await waitFor(() => attached(root), { label: "the lease again" });
  await waitFor(() => news.length > told, { label: "the news again" });
  const [again, ...more] = await hostPids(root);
  assert.notEqual(again, pid);
  assert.deepEqual(more, []);
});

// What an agent asks before the host knows of the window goes to the terminal alone.
for (const into of [150, 450, 850])
  test(`the next host knows of the window at once, killed ${into} ms after the lease was held`, async (t) => {
    const { root, link, states } = linkOn(t);
    await link.start();
    await waitFor(() => attached(root), { label: "the lease", interval: 5 });
    await delay(into);
    const [pid] = await hostPids(root);
    process.kill(pid, "SIGKILL");
    await waitFor(() => states.length === 3, { label: "the host to come back", interval: 5 });
    const ready = performance.now();
    await waitFor(() => attached(root), { label: "the lease again", interval: 5 });
    const ms = Math.round(performance.now() - ready);
    t.diagnostic(`held again after ${ms} ms`);
    assert.ok(ms < 300, `${ms} ms`);
  });

test("after five failures within a minute nothing is tried until the person asks", async (t) => {
  const { root, link, states } = linkOn(t);
  await link.start();
  const killed = new Set();
  const times = [];
  await waitFor(
    async () => {
      for (const pid of (await hostPids(root)).filter((one) => !killed.has(one))) {
        killed.add(pid);
        times.push(performance.now());
        process.kill(pid, "SIGKILL");
      }
      return link.current.state === "failed";
    },
    { label: "the end of the tries", timeout: 40_000, interval: 10 },
  );
  assert.deepEqual(link.current, { state: "failed", reason: "silent" });
  assert.equal(killed.size, 5);
  const [once, twice, later, last] = times.slice(1).map((at, i) => at - times[i]);
  assert.ok(once < 1_500, `at once: ${once}`);
  assert.ok(twice >= 1_000 && later >= 2_000 && last >= 5_000, [twice, later, last].join(" "));
  await delay(3_000);
  assert.deepEqual(await hostPids(root), []);
  await assert.rejects(link.call("hello", {}), { name: "HostError" });

  states.length = 0;
  await link.start();
  assert.deepEqual(states, ["starting", "ready"]);
  await waitFor(() => attached(root), { label: "the lease again" });
});

test("an older host that runs without work is replaced, a newer one stays", async (t) => {
  const older = linkOn(t);
  await older.link.start();
  const { started } = await older.link.call("hello", {});
  // The next window is newer than the host that runs.
  const newer = linkOn(t, { root: older.root, version: "99.0.0" });
  await newer.link.start();
  assert.equal(newer.link.current.state, "ready");
  assert.notEqual((await newer.link.call("hello", {})).started, started);
  assert.equal(versionIn(older.root), "99.0.0");
  // An older window comes back: it changes nothing and uses the host that runs.
  const running = (await newer.link.call("hello", {})).started;
  const back = linkOn(t, { root: older.root });
  await back.link.start();
  assert.equal(versionIn(older.root), "99.0.0");
  assert.equal((await back.link.call("hello", {})).started, running);
});

/** The same program as another file: what a build again under the same version looks like. */
function anotherBuild(t) {
  const again = join(cleanup(t).dir(scratch("build")), basename(binary));
  copyFileSync(binary, again);
  appendFileSync(again, "another build");
  return again;
}

test("another build of the window's version replaces the host that runs", async (t) => {
  const first = linkOn(t);
  await first.link.start();
  const { started, build } = await first.link.call("hello", {});
  assert.equal(build, buildOf(binary), "the installed program is the build the window brought");
  const again = anotherBuild(t);
  const next = linkOn(t, { root: first.root, bundled: again });
  await next.link.start();
  const running = (await next.link.call("hello", {})).started;
  assert.notEqual(running, started);
  const installed = readFileSync(installedBinary(first.root, process.platform));
  assert.ok(installed.equals(readFileSync(again)), "its program is installed");
  // The window of that build uses the host that runs.
  const same = linkOn(t, { root: first.root, bundled: again });
  await same.link.start();
  assert.equal((await same.link.call("hello", {})).started, running);
});

test("a peer that left before the host took it in ends no host", unix, async (t) => {
  const { root, link } = linkOn(t);
  await link.start();
  const { started } = await link.call("hello", {});
  const [pid] = await hostPids(root);
  process.kill(pid, "SIGSTOP");
  // The system takes the peer in for a host that stands still, and a Mac tells that host nothing of a
  // peer that has left when it looks.
  const peer = connect(placeOf(root));
  await once(peer, "connect");
  peer.destroy();
  await delay(100);
  process.kill(pid, "SIGCONT");
  assert.equal((await link.call("hello", {})).started, started);
  const next = new Client(root);
  t.after(() => next.close());
  assert.equal((await next.rpc("hello")).started, started, "the next peer is taken in");
});

test(
  "a host that slept when the window looked for it is decided about when it is awake",
  unix,
  async (t) => {
    const first = linkOn(t);
    await first.link.start();
    const { started } = await first.link.call("hello", {});
    const [pid] = await hostPids(first.root);
    await first.link.close();
    process.kill(pid, "SIGSTOP");
    const next = linkOn(t, { root: first.root, bundled: anotherBuild(t) });
    const start = next.link.start();
    // Longer than the window waits for its first word, shorter than the host waits for a window.
    await delay(6_000);
    assert.deepEqual(next.link.current, { state: "starting" });
    process.kill(pid, "SIGCONT");
    await start;
    assert.notEqual((await next.link.call("hello", {})).started, started);
    assert.ok(
      next.lines.some((line) => line.startsWith("Replacing the running host")),
      next.lines.join("\n"),
    );
  },
);

/** A newer window at an older host in which an agent works that was started here. */
async function linkOnWorking(t) {
  const own = cleanup(t);
  const agents = standInAgents();
  own.dir(agents.dir);
  agents.scenario("claude", [{ expect: "user" }, { sleep: 60_000 }, { result: "Done." }]);
  const { dir, repo } = makeRepo();
  own.dir(dir);
  process.env.LEMON_AGENT_BIN_DIR = agents.bin;
  t.after(() => delete process.env.LEMON_AGENT_BIN_DIR);

  const older = linkOn(t);
  await older.link.start();
  const { id: workspace } = await ask(older.root, "journal.open", { root: repo });
  const { session } = await older.link.call("session.start", {
    workspace,
    tool: "claude-code",
    mode: "direct",
    prompt: "Say something",
    change: "older-start",
  });
  const { started } = await older.link.call("hello", {});
  await older.link.close();

  const { root } = older;
  const { link } = linkOn(t, { root, version: "99.0.0" });
  await link.start();
  assert.equal(link.current.state, "ready");
  assert.equal((await link.call("hello", {})).started, started, "its work goes on");
  assert.equal(versionIn(root), VERSION);
  const replaced = async () => {
    await waitFor(
      async () => {
        const now = await hello(root);
        return now && now.started !== started && link.current.state === "ready";
      },
      { label: "the older host to be replaced" },
    );
    assert.equal(versionIn(root), "99.0.0");
    await waitFor(() => attached(root), { label: "the lease of the new host" });
  };
  return { root, link, session, started, replaced };
}

test("an older host that works is used, and replaced when its work is over", async (t) => {
  const { link, session, replaced } = await linkOnWorking(t);
  await link.call("session.stop", { session, change: "older-stop" });
  await replaced();
});

test("an older host is not replaced under a call that waits for its answer", async (t) => {
  const { root, link, session, started, replaced } = await linkOnWorking(t);
  // The host answers this one after 3 s, because nothing reaches that number.
  const after = Number.MAX_SAFE_INTEGER;
  const held = link.call("journal.wait", { after, timeoutMs: 3_000 });
  await ask(root, "session.stop", { session, change: "older-stop" });
  await waitFor(async () => (await ask(root, "app.state"))?.running === 0, { label: "the end" });
  await delay(1_000);
  assert.equal((await hello(root)).started, started);
  assert.equal(typeof (await held).seq, "number", "the page has its answer");
  // The connection of the news waits up to 20 s for a change: this is not left to it.
  await replaced();
});

/**
 * Like `linkOn`, with a played host as the one the window came with. `installed` is the one that a
 * window before it left there: both programs speak of the one host that runs.
 */
function linkOnPlayed(t, now, next, installed) {
  const own = cleanup(t);
  const folder = own.dir(scratch("played"));
  const bin = join(folder, "data", "bin");
  if (installed) {
    const { program } = playHost(folder, { next: installed });
    mkdirSync(bin, { recursive: true });
    const old = join(bin, basename(program));
    copyFileSync(program, old);
    // Two builds never have the same time, as these two files could.
    utimesSync(old, 1_700_000_000, 1_700_000_000);
    writeFileSync(join(bin, "version"), `${installed.version}\n`);
  }
  const host = playHost(folder, { now, next });
  const states = [];
  const link = new HostLink({
    root: join(folder, "data"),
    version: "0.2.0",
    bundled: host.program,
    log: () => {},
    onState: (state) => states.push(state.reason ?? state.state),
    onNews: () => {},
  });
  own.host({ stop: async () => (await link.close(), host.write(null)) });
  return { link, host, states, bin };
}
const NEXT = { version: "0.2.0", app: 1, started: 2, running: 0 };

test("an older host with another contract keeps its work, and the window waits for the end of it", async (t) => {
  const older = { version: "0.1.0", app: 0, started: 1, running: 1 };
  const { link, host, states } = linkOnPlayed(t, older, NEXT);
  await link.start();
  assert.deepEqual(link.current, { state: "failed", reason: "olderHost", version: "0.1.0" });
  await delay(6_000);
  assert.equal(host.read().started, 1, "nobody stopped it");
  assert.deepEqual(states, ["olderHost"], "it is asked quietly");
  host.set({ running: 0 });
  await waitFor(() => link.current.state === "ready", { label: "the window to connect" });
  assert.equal(host.read().version, "0.2.0");
});

test("an older host with another contract and no work is replaced at once", async (t) => {
  const older = { version: "0.1.0", app: 0, started: 1, running: 0 };
  const { link, host } = linkOnPlayed(t, older, NEXT);
  await link.start();
  assert.equal(link.current.state, "ready");
  assert.equal(host.read().version, "0.2.0");
});

test("a program is not installed over an older host that does not end, and the window waits for the end of it", async (t) => {
  const older = { version: "0.1.0", started: 1, running: 0, stays: true };
  const { link, host, states, bin } = linkOnPlayed(t, older, NEXT);
  await link.start();
  const { why, ...rest } = link.current;
  assert.deepEqual(rest, { state: "failed", reason: "olderHost", version: "0.1.0" });
  assert.equal(why?.code, "versions.older.stays");
  assert.deepEqual(states, ["olderHost"], "it was never ready with the old one");
  assert.equal(existsSync(join(bin, "version")), false);
  assert.equal(host.read().version, "0.1.0");
  assert.equal(host.read().asked, 1);

  await waitFor(() => host.read().asked === 2, { label: "it to be asked again", timeout: 8_000 });
  await delay(1_000);
  assert.deepEqual(states, ["olderHost"], "the window shows the same meanwhile");
  host.write(null);
  await waitFor(() => link.current.state === "ready", { label: "the window to connect" });
  assert.equal(host.read().version, "0.2.0");
});

test("an older host that says nothing any more still holds the data folder", async (t) => {
  const older = { version: "0.1.0", started: 1, running: 0, stays: "mute" };
  const { link, states, bin } = linkOnPlayed(t, older, NEXT);
  await link.start();
  assert.equal(link.current.why?.code, "versions.older.stays");
  assert.deepEqual(states, ["olderHost"]);
  assert.equal(existsSync(join(bin, "version")), false);
});

test("a host that says nothing when the window looks for it is decided about when it answers", async (t) => {
  const older = { version: "0.1.0", started: 1, running: 1, mute: true };
  const { link, host, states, bin } = linkOnPlayed(t, older, NEXT);
  const started = link.start();
  await delay(7_000);
  host.set({ mute: false });
  await started;
  assert.deepEqual(link.current, { state: "ready", version: "0.1.0" });
  assert.deepEqual(states, ["ready"]);
  const { started: same, asked } = host.read();
  assert.deepEqual([same, asked], [1, undefined], "nobody asked it to end");
  assert.equal(existsSync(join(bin, "version")), false, "nothing was installed over it");
  host.set({ running: 0 });
  await waitFor(() => link.current.version === "0.2.0", { label: "its work to be over" });
});

test("a host that goes without a word makes room for the window's own", async (t) => {
  const older = { version: "0.1.0", started: 1, running: 1 };
  const installed = { ...older, started: 7 };
  const { link, host, bin } = linkOnPlayed(t, { ...older, mute: true }, NEXT, installed);
  const started = link.start();
  await delay(6_000);
  host.write(null);
  await started;
  assert.deepEqual(link.current, { state: "ready", version: "0.2.0" });
  assert.equal(host.read().started, NEXT.started, "and not the one that is installed");
  assert.equal(readFileSync(join(bin, "version"), "utf8").trim(), "0.2.0");
});

test("a host that cannot say its build is used, one from before builds were told apart is not", async (t) => {
  for (const [build, started] of [
    [null, 1],
    [undefined, 5],
  ]) {
    const now = { version: "0.2.0", started: 1, running: 0, build };
    const { link, host } = linkOnPlayed(t, now, { ...NEXT, started: 5 });
    await link.start();
    assert.equal(link.current.state, "ready");
    assert.equal(host.read().started, started);
  }
});

for (const [app, current] of [
  [1, { state: "ready", version: "0.1.0" }],
  [0, { state: "failed", reason: "install" }],
])
  test(
    `the window's program cannot be installed, and the old one speaks contract ${app}`,
    unix,
    async (t) => {
      const older = { version: "0.1.0", app, started: 7, running: 0 };
      const { link, host, states, bin } = linkOnPlayed(t, null, NEXT, older);
      chmodSync(bin, 0o500);
      try {
        await link.start();
        assert.deepEqual(link.current, current);
        await delay(1_000);
        assert.deepEqual(states, [current.reason ?? current.state], "it is settled");
        assert.equal(host.read().started, 7);
      } finally {
        chmodSync(bin, 0o700);
      }
      if (app === 1) return;
      await link.start();
      assert.deepEqual(link.current, { state: "ready", version: "0.2.0" });
    },
  );

test("a newer host with another contract is left alone, with and without work", async (t) => {
  for (const running of [0, 1]) {
    const newer = { version: "0.3.0", app: 2, started: 1, running };
    const { link, host } = linkOnPlayed(t, newer, NEXT);
    await link.start();
    assert.deepEqual(link.current, { state: "failed", reason: "newerHost", version: "0.3.0" });
    assert.equal(host.read()?.version, "0.3.0", "it runs on");
  }
});

test("a newer host that is installed is started and not replaced", async (t) => {
  for (const [app, state] of [
    [1, "ready"],
    [2, "failed"],
  ]) {
    const newer = { version: "0.3.0", app, started: 3, running: 0 };
    const { link, host } = linkOnPlayed(t, null, newer);
    const bin = join(host.program, "..", "data", "bin");
    mkdirSync(bin, { recursive: true });
    copyFileSync(host.program, join(bin, basename(host.program)));
    writeFileSync(join(bin, "version"), "0.3.0\n");
    await link.start();
    assert.equal(link.current.state, state);
    assert.equal(link.current.version, "0.3.0");
    if (state === "failed") assert.equal(link.current.reason, "newerHost");
    assert.equal(readFileSync(join(bin, "version"), "utf8").trim(), "0.3.0");
  }
});

test("what cannot start says why and starts when it can", async (t) => {
  const missing = linkOn(t, { bundled: join(scratch("none"), "lemonade-host") });
  await missing.link.start();
  assert.deepEqual(missing.link.current, { state: "failed", reason: "missing" });
  await assert.rejects(missing.link.call("hello", {}), { name: "HostError" });

  const blocked = linkOn(t);
  writeFileSync(blocked.root, "a file where the folder belongs");
  await blocked.link.start();
  assert.deepEqual(blocked.link.current, { state: "failed", reason: "install" });
});
