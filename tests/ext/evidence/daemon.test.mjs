// The guard of the codex daemon in a real run (driver/daemon.cjs), on a fake CODEX_HOME and with a
// stand-in codex that stops a stand-in daemon: only what the run made goes, a daemon that was there
// before or that another codex may use stays, and a run that was killed is cleaned up later.
//   node --test tests/ext/evidence/daemon.test.mjs
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { codexProcesses, markDaemon, markerIn, removeDaemon, sinceMarker } = createRequire(
  import.meta.url,
)("./driver/daemon.cjs");
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** A CODEX_HOME, an evidence folder and a codex whose `daemon stop` writes the file `stopped`. */
function setup(t, { exit = 0 } = {}) {
  mkdirSync(join(repo, "test-results"), { recursive: true });
  const dir = mkdtempSync(join(repo, "test-results", "daemon-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const codexHome = join(dir, "codex-home");
  mkdirSync(codexHome);
  writeFileSync(join(codexHome, "config.toml"), "model = 'x'\n");
  const codex = join(dir, "codex.sh");
  writeFileSync(codex, `#!/bin/sh\necho "$@" > "${join(dir, "stopped")}"\nexit ${exit}\n`);
  chmodSync(codex, 0o755);
  const lines = [];
  return {
    dir,
    codexHome,
    codex,
    out: join(dir, "out"),
    run: join(dir, "run"),
    packages: join(codexHome, "packages"),
    control: join(codexHome, "app-server-control"),
    stopped: () => existsSync(join(dir, "stopped")),
    install() {
      mkdirSync(join(this.packages, "bin"), { recursive: true });
      writeFileSync(join(this.packages, "bin", "codex"), "x");
      mkdirSync(this.control);
    },
    daemon() {
      return this.program({ pid: 7001, exe: join(this.packages, "bin", "codex") });
    },
    program: (over) => ({
      pid: 7002,
      start: "5",
      exe: "/usr/lib/codex/codex",
      args: [],
      cwd: "/home/x/other",
      ...over,
    }),
    lines,
    log: (line) => lines.push(line),
  };
}

test("the daemon of the run is stopped, and only its two folders go", (t) => {
  const s = setup(t);
  markDaemon(s);
  s.install();
  const running = () => (s.stopped() ? [] : [s.daemon()]);
  assert.equal(removeDaemon({ ...s, running }), true, s.lines.join("\n"));
  assert.ok(s.stopped());
  assert.ok(!existsSync(s.packages) && !existsSync(s.control) && !existsSync(markerIn(s.out)));
  assert.ok(existsSync(join(s.codexHome, "config.toml")));
  // Without a marker there is nothing to do.
  s.install();
  assert.equal(removeDaemon({ ...s, running: () => [s.daemon()] }), true);
  assert.ok(existsSync(s.packages));
});

test("a daemon that was there before stays", (t) => {
  const s = setup(t);
  s.install();
  markDaemon(s);
  assert.equal(removeDaemon({ ...s, running: () => [s.daemon()] }), true);
  assert.ok(!s.stopped() && existsSync(s.packages) && existsSync(s.control));
  assert.ok(!existsSync(markerIn(s.out)));
});

test("another codex that may have joined keeps the daemon, and the next start removes it", (t) => {
  const s = setup(t);
  markDaemon(s);
  s.install();
  const joined = s.program({});
  assert.equal(removeDaemon({ ...s, running: () => [s.daemon(), joined] }), false);
  assert.ok(!s.stopped() && existsSync(s.packages) && existsSync(markerIn(s.out)));
  assert.match(s.lines.join("\n"), /another codex may use it: 7002/);
  assert.throws(() => markDaemon(s), /not cleaned up/);
  const running = () => (s.stopped() ? [] : [s.daemon()]);
  assert.equal(removeDaemon({ ...s, running }), true);
  assert.ok(!existsSync(s.packages) && !existsSync(markerIn(s.out)));
});

test("a daemon that codex cannot stop is not removed under it", (t) => {
  const s = setup(t, { exit: 1 });
  markDaemon(s);
  s.install();
  assert.equal(removeDaemon({ ...s, running: () => [] }), false);
  assert.ok(existsSync(s.packages) && existsSync(s.control) && existsSync(markerIn(s.out)));
});

test("who counts as joined: not those from before, the run's own, or codex without the daemon", (t) => {
  const s = setup(t);
  const before = {
    run: s.run,
    folders: [{ path: s.packages }, { path: s.control }],
    processes: [
      { pid: 11, start: "1" },
      { pid: 12, start: "1" },
    ],
  };
  const found = sinceMarker(before, [
    s.program({ pid: 11, start: "1" }),
    s.program({ pid: 12, start: "9" }),
    s.program({ pid: 13, cwd: join(s.run, "ws") }),
    s.program({ pid: 14, args: ["--no-daemon"] }),
    s.program({ pid: 15, args: ["app-server"] }),
    s.program({ pid: 16, args: ["exec", "x"] }),
    s.daemon(),
  ]);
  assert.deepEqual(
    [found.daemon, found.joined, found.gone].map((list) => list.map((p) => p.pid)),
    [[7001], [12], [12]],
  );
  for (const p of codexProcesses())
    assert.ok(p.pid > 0 && /^\d+$/.test(p.start), JSON.stringify(p));
});
