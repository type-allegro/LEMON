// Claim 7, the parts that held: hostile IDs and paths, envelope refusals, leaks, remote shutdown,
// and opening, listing and exporting without starting a process. The two boundary defects have
// their own scripts (envelope-unknown-params, bridge-ends-on-bad-line).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import {
  Lab,
  buildLibrary,
  startParams,
  settled,
  allEvents,
  outcome,
  rawLines,
  tree,
  secretsOf,
  leaks,
  delay,
  fresh,
  BUDGET,
} from "./support.mjs";
import { Client, identity, profile, scratch, serve } from "../host.mjs";

function hostile(root) {
  return [
    "..",
    "../x",
    "..\\x",
    "x/../../y",
    "C:\\Windows\\win.ini",
    "C:/Windows/win.ini",
    "c:",
    "\\\\server\\share\\x",
    "\\\\?\\C:\\x",
    "\\\\.\\pipe\\x",
    "x:stream",
    "x::$DATA",
    "x.json",
    ".",
    "",
    "a".repeat(81),
    "a".repeat(70000),
    "x\u0000y",
    "x\ny",
    "x\u001fy",
    "x\u202ey",
    "%2e%2e%2f",
    "~user",
    root,
    join(root, "store", "ledger.sqlite3"),
    join(root, "identity", "peer.key"),
  ];
}
// Inside the ID alphabet but names that Windows treats specially.
const devices = ["CON", "NUL", "aux", "COM1", "LPT9", "a".repeat(80)];

test("no method accepts a path or ID that reaches outside the host folder", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const call = lab.call;
  const { project, focus } = await buildLibrary(call);
  const { start } = await startParams(call, project, focus);
  const view = await call("run.start", start);
  const run = view.run.id;
  const done = await settled(call, project, run);
  const attempt = done.attempts[0].id;
  const artifact = done.attempts[0].result.artifacts[0].path;
  const change = (await call("project.history", { project, limit: 1 })).changes[0].id;
  const parent = dirname(lab.root);
  const outsideBefore = readdirSync(parent).sort();
  const insideBefore = tree(lab.root, (p) => p.startsWith("store/ledger"));

  const base = (await call("project.open", { project })).blueprint.revision;
  const targets = {
    "project.open": { project },
    "project.export": { project },
    "project.history": { project, limit: 5 },
    "project.change": { project, id: change },
    "project.revert": { project, base, change: "probe-revert", target: change },
    "run.show": { project, run },
    "run.events": { project, run, after: 0 },
    "run.list": { project },
    "run.packet": { project, run, task: "implementation", attempt },
    "run.artifact": { project, run, attempt, path: artifact },
    "run.cancel": { project, run, command: "probe-cancel" },
  };
  const results = [];
  for (const [method, params] of Object.entries(targets)) {
    for (const key of Object.keys(params)) {
      if (["limit", "after", "task", "base"].includes(key)) continue;
      for (const value of [...hostile(lab.root), ...devices]) {
        const r = await outcome(call(method, { ...params, [key]: value }));
        const isCommand = key === "command" || (method === "project.revert" && key === "change");
        // A command or change ID inside the alphabet is just a new ID. Everything else must be
        // refused.
        const alphabet = /^[A-Za-z0-9_-]{1,80}$/.test(value);
        if (r.ok && !(isCommand && alphabet))
          results.push(`${method}.${key}=${JSON.stringify(value).slice(0, 40)} was accepted`);
        if (!r.ok && !["invalid", "not_found", "stale", "conflict"].includes(r.error.kind))
          results.push(`${method}.${key}: ${r.error.kind} ${r.error.message}`);
      }
    }
  }
  assert.deepEqual(results, []);
  // The parent is the shared temporary folder, where other processes add files too. Only a name
  // that one of the hostile values could produce counts.
  const created = readdirSync(parent).filter((n) => !outsideBefore.includes(n));
  const reachable = /^(x|y|\.\.|%2e|~user|a{60,}|con|nul|aux|com1|lpt9)([.:\s]|$)/i;
  assert.deepEqual(
    created.filter((n) => reachable.test(n)),
    [],
    "nothing was created next to the root",
  );
  const insideAfter = tree(lab.root, (p) => p.startsWith("store/ledger"));
  assert.deepEqual(Object.keys(insideAfter).sort(), Object.keys(insideBefore).sort());
  for (const value of ["C:\\x", "\\\\?\\C:\\x"]) assert.equal(existsSync(value), false);
});

test("wrong protocol, wrong IDs and unknown run or project params are refused", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const { project } = await buildLibrary(lab.call);
  const frame = (fields) =>
    JSON.stringify({
      jsonrpc: "2.0",
      id: "ok-1",
      protocol: 1,
      method: "hello",
      params: {},
      ...fields,
    });
  const cases = [
    ["protocol 0", frame({ id: "p0", protocol: 0 }), -32000, "unsupported", "p0"],
    ["protocol 2", frame({ id: "p2", protocol: 2 }), -32000, "unsupported", "p2"],
    ["protocol as text", frame({ protocol: "1" }), -32600, "invalid", null],
    ["no protocol", frame({ protocol: undefined }), -32600, "invalid", null],
    ["jsonrpc 1.0", frame({ id: "j1", jsonrpc: "1.0" }), -32000, "unsupported", "j1"],
    ["numeric id", frame({ id: 5 }), -32600, "invalid", null],
    ["no id", frame({ id: undefined }), -32600, "invalid", null],
    ["id with a space", frame({ id: "a b" }), -32000, "invalid", null],
    ["id of 81 characters", frame({ id: "a".repeat(81) }), -32000, "invalid", null],
    ["id with a slash", frame({ id: "x/y" }), -32000, "invalid", null],
    ["unknown envelope field", frame({ extra: 1 }), -32600, "invalid", null],
    ["positional params", frame({ id: "pa", params: [] }), -32000, "invalid", "pa"],
    ["unknown method", frame({ id: "um", method: "shell.exec" }), -32000, "unsupported", "um"],
    ["not JSON", "hello there", -32600, "invalid", null],
  ];
  const reply = await rawLines(
    lab.root,
    cases.map(([, line]) => line + "\n"),
  );
  assert.equal(reply.code, 0, reply.err);
  assert.equal(reply.out.length, cases.length);
  cases.forEach(([label, , code, kind, id], i) => {
    const message = JSON.parse(reply.out[i]);
    assert.deepEqual(
      [message.id, message.error?.code, message.error?.data?.kind],
      [id, code, kind],
      label,
    );
  });
  const methods = (await lab.call("hello")).methods.filter(
    (m) => !["hello", "shutdown"].includes(m),
  );
  for (const method of methods) {
    const r = await outcome(lab.call(method, { project, nonsense: 1 }));
    assert.equal(r.error?.kind, "invalid", method);
  }
});

test("no reply, event, export or log contains the data folder, the user name or key bytes", async (t) => {
  const lab = await Lab.open(t, { hold: 0 });
  const call = lab.call;
  const { project, focus } = await buildLibrary(call);
  const { start, proposal } = await startParams(call, project, focus);
  const run = (await call("run.start", start)).run.id;
  await settled(call, project, run);
  // Refusals of every kind, a spawn failure (claude is off on every test host) and a damaged file.
  await outcome(call("project.open", { project: "missing" }));
  await outcome(call("project.open", { project: "../x" }));
  await outcome(call("run.approve", { project, run: "run-x", command: fresh("x") }));
  const forClaude = await call("context.preview", {
    project,
    focus,
    role: "implementation",
    provider: "claude",
    proposal,
    excluded: [],
    budget: BUDGET,
  });
  const failing = (
    await call("run.start", {
      ...start,
      command: fresh("claude"),
      implementation: { provider: "claude", model: null },
      expect: { ...start.expect, implementation: forClaude.sha256 },
    })
  ).run.id;
  await settled(call, project, failing);
  const texts = [...lab.transcript];
  for (const r of [run, failing]) texts.push(JSON.stringify(await allEvents(call, project, r)));
  texts.push((await call("project.export", { project })).json);
  await call("run.approve", { project, run, command: fresh("approve") });
  await lab.stop();
  writeFileSync(join(lab.root, "store", "projects", project + ".json"), "{ damaged");
  await lab.start();
  for (const method of ["project.open", "project.export", "project.propose"])
    await outcome(
      lab.call(method, { project, ...(method === "project.propose" ? { focus } : {}) }),
    );
  await outcome(lab.call("project.history", { project, limit: 3 }));
  await outcome(lab.call("project.list"));
  texts.push(...lab.transcript);
  const logs = join(lab.root, "logs");
  if (existsSync(logs))
    for (const name of readdirSync(logs)) texts.push(readFileSync(join(logs, name), "latin1"));
  const secrets = secretsOf(lab.root);
  assert.ok(secrets.length > 6);
  const found = texts.flatMap((text) => leaks(text, secrets));
  assert.deepEqual([...new Set(found)], []);
});

test("shutdown is refused on a remote connection and the host keeps serving", async (t) => {
  const dir = scratch("audit-remote");
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  const clientRoot = join(dir, "laptop");
  const hostRoot = join(dir, "desktop");
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const link = {
    name: "audit",
    client: "127.0.0.1",
    host: "127.0.0.1",
    port: socket.address().port,
  };
  socket.close();
  await once(socket, "close");
  const clientLink = profile(join(dir, "client.json"), { ...link, peerKey: identity(hostRoot) });
  const serverLink = profile(join(dir, "host.json"), { ...link, peerKey: identity(clientRoot) });
  const server = await serve(hostRoot, serverLink);
  try {
    const remote = new Client(clientRoot, clientLink);
    try {
      const hello = await remote.rpc("hello");
      assert.equal(hello.remote, true);
      assert.equal(hello.methods.includes("shutdown"), false);
      await assert.rejects(remote.rpc("shutdown"), /Unsupported/);
      await assert.rejects(remote.rpc("shutdown", { force: true }), /Unsupported/);
      assert.equal((await remote.rpc("host.status")).links.length, 0);
    } finally {
      await remote.close();
    }
    await delay(300);
    assert.equal(server.process.exitCode, null, "the host is still running");
    assert.equal((await server.client.rpc("hello")).remote, false);
  } finally {
    await server.stop();
  }
});

test("opening, listing and exporting a project start no process and run nothing", async (t) => {
  // Every stand-in this host could start would wait 5 s, so a poll cannot miss one.
  const lab = await Lab.open(t, { hold: 5000 });
  const call = lab.call;
  const evil = [
    "$(calc.exe)",
    "`calc.exe`",
    "; calc.exe",
    "& calc.exe",
    "| calc.exe",
    "require('child_process').execSync('calc.exe')",
    "<script>alert(1)</script>",
    "import('node:child_process')",
  ].join(" ");
  const { project, focus, state } = await buildLibrary(call, { name: "Evil " + evil });
  let s = state;
  for (const n of s.blueprint.nodes) {
    s = await call("project.edit", {
      project,
      base: s.blueprint.revision,
      change: fresh("evil"),
      instruction: false,
      edit: { op: "rename", id: n.id, title: evil.slice(0, 200), detail: evil },
    });
  }
  const watcher = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `while ($true) { Get-CimInstance Win32_Process -Filter "ParentProcessId=${lab.pid}" | ` +
        `ForEach-Object { "$($_.ProcessId) $($_.Name)" }; "tick"; Start-Sleep -Milliseconds 40 }`,
    ],
    { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
  );
  const seen = [];
  let ticks = 0;
  createInterface({ input: watcher.stdout }).on("line", (line) => {
    if (line.trim() === "tick") ticks++;
    else if (line.trim()) seen.push(line.trim());
  });
  t.after(() => watcher.kill());
  while (ticks < 2) await delay(50);
  // Windows gives every console process a conhost.exe child at start. Only what appears during
  // the calls counts.
  const baseline = new Set(seen.splice(0));
  const before = tree(lab.root, (p) => p.startsWith("store/ledger"));
  for (let i = 0; i < 40; i++) {
    await call("project.list");
    await call("project.open", { project, focus });
    await call("project.export", { project });
    await call("project.history", { project, limit: 500 });
  }
  const ticked = ticks;
  while (ticks < ticked + 3) await delay(50);
  watcher.kill();
  assert.deepEqual(
    [...new Set(seen)].filter((line) => !baseline.has(line)),
    [],
    "no new child process of the host was seen",
  );
  assert.ok(ticks > 5, "the watcher polled while the calls ran");
  assert.deepEqual(await call("host.status"), { activeRuns: 0, links: [] });
  assert.deepEqual((await call("run.list", { project })).runs, []);
  assert.deepEqual(
    tree(lab.root, (p) => p.startsWith("store/ledger")),
    before,
  );
  assert.equal((await call("project.open", { project })).blueprint.name, "Evil " + evil);
});
