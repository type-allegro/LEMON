// The parts of docs/extension.md that depend on how the operating system treats files and
// processes: hooks run as written from a root with a space and a non-ASCII letter, a host that is
// killed between storing and deleting a spool file, and a host binary that is replaced while a
// host runs from it. They run on Linux and on Windows; where the systems differ the test says so.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Client } from "../host.mjs";
import {
  allEvents,
  binary,
  cleanup,
  ensureHost,
  extensionCode,
  git,
  hook,
  scratch,
  serve,
  waitFor,
} from "./support/index.mjs";

ensureHost();

const WINDOWS = process.platform === "win32";

/** Runs a hook as Claude Code does: the program and its arguments, no shell, the payload on stdin. */
async function runHook(entry, payload) {
  const child = spawn(entry.command, entry.args, {
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify(payload));
  const [code] = await once(child, "close");
  assert.equal(code, 0, `${entry.command} exited ${code}`);
  assert.equal(out, "", "a hook prints nothing");
}

/** A client that is connected to the host of `root`: a client that found no host stays closed. */
async function connected(root) {
  let client = null;
  await waitFor(
    async () => {
      client = new Client(root);
      if ((await client.rpc("hello").catch(() => null)) !== null) return true;
      await client.close();
      return false;
    },
    { label: "the host to answer" },
  );
  return client;
}

/** The hook entry of one event in the settings that Connect writes. */
function entryOf(settings, event) {
  const found = settings.hooks[event]?.[0]?.hooks?.[0];
  assert.ok(found, `Connect wrote a hook for ${event}`);
  return found;
}

test("Connect's exec-form hooks run from a root with a space and a non-ASCII letter", async (t) => {
  const clean = cleanup(t);
  const base = clean.dir(scratch("hooks-unicode"));
  const root = join(base, "LEMON Ö root");
  const repo = join(base, "wörk space", "shöp api");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  mkdirSync(join(repo, "src"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "src", "ünï file.txt"), "one\ntwo\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "Initial synthetic commit");

  // What the extension does at activation: put the host program into <root>/bin.
  const { hooks, install, paths } = extensionCode();
  const logged = [];
  const installed = await install.installBinary({
    bundled: binary,
    root,
    version: "9.9.9",
    platform: process.platform,
    log: (line) => logged.push(line),
    shutdown: async () => {},
  });
  assert.equal(installed.action, "copied", logged.join("\n"));
  assert.equal(installed.binary, paths.installedBinary(root, process.platform));
  assert.ok(existsSync(installed.binary));
  assert.equal(readFileSync(join(root, "bin", "version"), "utf8").trim(), "9.9.9");

  // What "LEMON: Connect Claude Code" writes.
  const edit = hooks.connectHooks(null, root, process.platform);
  assert.ok(edit.ok);
  const settings = JSON.parse(edit.text);
  const forward = root.replaceAll("\\", "/");
  const exe = WINDOWS ? ".exe" : "";
  for (const entries of Object.values(settings.hooks)) {
    for (const { hooks: list } of entries) {
      for (const h of list) {
        assert.equal(h.command, `${forward}/bin/lemon-host${exe}`);
        assert.ok(!h.command.includes("\\"), "forward slashes");
        assert.deepEqual(h.args.slice(0, 3), ["record", "--root", forward]);
      }
    }
  }
  assert.match(settings.hooks.UserPromptSubmit[0].hooks[0].command, /LEMON Ö root/);

  const host = clean.host(await serve(root));
  const session = "unicode-session-0001";
  const file = join(repo, "src", "ünï file.txt");
  const common = { cwd: repo };
  await runHook(
    entryOf(settings, "SessionStart"),
    hook(session, "SessionStart", repo, { source: "startup", model: "claude-test-1" }),
  );
  await runHook(
    entryOf(settings, "UserPromptSubmit"),
    hook(session, "UserPromptSubmit", repo, { prompt: "Zwei Zeilen für Zoë" }),
  );
  const input = { file_path: file, content: "dropped" };
  await runHook(
    entryOf(settings, "PreToolUse"),
    hook(session, "PreToolUse", repo, { tool_name: "Write", tool_input: input, ...common }),
  );
  writeFileSync(file, "one\ntwo\nthree ✓\n");
  await runHook(
    entryOf(settings, "PostToolUse"),
    hook(session, "PostToolUse", repo, {
      tool_name: "Write",
      tool_input: input,
      tool_response: {},
      ...common,
    }),
  );
  await runHook(
    entryOf(settings, "Stop"),
    hook(session, "Stop", repo, { last_assistant_message: "Fertig. ✓" }),
  );
  await runHook(entryOf(settings, "SessionEnd"), hook(session, "SessionEnd", repo, {}));

  const workspace = await host.client.rpc("journal.open", { root: repo });
  assert.equal(workspace.name, "shöp api");
  const events = await waitFor(
    async () => {
      const all = await allEvents(host.client, workspace.id);
      return all.length >= 5 ? all : null;
    },
    { label: "the events of the hooks" },
  );
  assert.deepEqual(
    events.map((e) => e.kind),
    ["session", "prompt", "edit", "message", "session"],
  );
  const edited = events.find((e) => e.kind === "edit");
  assert.equal(edited.detail.path, "src/ünï file.txt");
  assert.equal(edited.detail.added, 1);
  assert.equal(events.find((e) => e.kind === "prompt").detail.text, "Zwei Zeilen für Zoë");
  assert.equal(events.find((e) => e.kind === "message").detail.text, "Fertig. ✓");
  const status = await host.client.rpc("journal.status", {});
  assert.equal(status.spoolBad, 0);
  assert.equal(status.spoolPending, 0);
});

const SESSION = "kill-session-0001";

/** A spool document as `lemon-host record` writes it. */
function spoolDocument(cwd, n, at) {
  return {
    v: 1,
    source: "claude-code",
    phase: "post",
    at,
    cwd,
    pid: 4242,
    payload: hook(SESSION, "UserPromptSubmit", cwd, { prompt: `prompt ${n}` }),
    files: [],
  };
}

test("a host killed while it ingests the spool loses nothing and stores nothing twice", async (t) => {
  const clean = cleanup(t);
  const base = clean.dir(scratch("host-killed"));
  const root = join(base, "root");
  const repo = join(base, "repo");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  const count = 150;
  const spool = join(root, "spool");
  mkdirSync(spool, { recursive: true });
  const start = Date.now();
  for (let n = 0; n < count; n++) {
    const at = start + n;
    const name = `${String(at).padStart(16, "0")}-4242-${n.toString(16).padStart(4, "0")}.json`;
    writeFileSync(join(spool, name), JSON.stringify(spoolDocument(repo, n, at)));
  }
  const pending = () => readdirSync(spool).filter((f) => f.endsWith(".json")).length;

  // Kill the host twice, as soon as it has started on the files: a hard kill, not a shutdown. On
  // Windows that is TerminateProcess, so the host cannot close the journal or delete a file.
  const killed = [];
  for (let round = 0; round < 2; round++) {
    const host = await serve(root);
    await waitFor(() => pending() < count, { label: "the host to begin", interval: 5 });
    killed.push(pending());
    host.process.kill("SIGKILL");
    await once(host.process, "exit");
    await host.client.close();
  }
  console.log(`  spool files left when the host was killed: ${killed.join(", ")} of ${count}`);

  const host = clean.host(await serve(root));
  await waitFor(async () => (await host.client.rpc("journal.status", {})).spoolPending === 0, {
    label: "the spool to be empty",
    timeout: 30_000,
  });
  assert.equal(pending(), 0);
  const workspace = await host.client.rpc("journal.open", { root: repo });
  const events = (await allEvents(host.client, workspace.id)).filter((e) => e.kind === "prompt");
  assert.deepEqual(
    events.map((e) => e.detail.text).sort(),
    Array.from({ length: count }, (_, n) => `prompt ${n}`).sort(),
    "every prompt exactly once",
  );
  // One session, and one episode per prompt (section 22.2).
  const sessions = (
    await host.client.rpc("journal.sessions", { workspace: workspace.id, limit: 10 })
  ).sessions;
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].counts.prompts, count);
  const episodes = (
    await host.client.rpc("journal.episodes", { workspace: workspace.id, limit: 500 })
  ).episodes;
  assert.equal(episodes.length, count);
  assert.ok(episodes.every((e) => e.session === sessions[0].id));
  const status = await host.client.rpc("journal.status", {});
  assert.equal(status.spoolBad, 0);
});

/** `bundled` with a few more bytes: another binary of the same program. */
function variant(path, extra) {
  const out = `${path}.variant`;
  copyFileSync(binary, out);
  appendFileSync(out, extra);
  return out;
}

test("the host program is replaced while a host runs from it", async (t) => {
  const clean = cleanup(t);
  const base = clean.dir(scratch("host-replaced"));
  const root = join(base, "LEMON Ö root");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const { install, paths } = extensionCode();
  const logged = [];
  const options = (bundled, version, extra = {}) => ({
    bundled,
    root,
    version,
    platform: process.platform,
    log: (line) => logged.push(line),
    shutdown: async () => {},
    ...extra,
  });
  const first = await install.installBinary(options(binary, "1.0.0"));
  assert.equal(first.action, "copied", logged.join("\n"));
  const installed = paths.installedBinary(root, process.platform);

  // A host that runs from <root>/bin, as the one the extension starts does.
  const running = spawn(installed, ["serve", "--root", root], {
    windowsHide: true,
    stdio: "ignore",
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
  });
  const exited = once(running, "exit");
  clean.host({
    stop: async () => {
      if (running.exitCode === null && !running.signalCode) running.kill();
      await exited;
    },
  });
  const client = await connected(root);
  clean.host({ stop: () => client.close() });

  const next = variant(join(base, "next.exe"), "next one");
  const same = readFileSync(installed);
  if (WINDOWS) {
    // The premise: a running program cannot be replaced.
    const probe = `${installed}.probe`;
    copyFileSync(next, probe);
    assert.throws(
      () => renameSync(probe, installed),
      (e) => ["EPERM", "EBUSY", "EACCES"].includes(e.code),
    );
    rmSync(probe, { force: true });
    assert.deepEqual(readFileSync(installed), same);
  }

  // 1. Another version arrives. The old host is asked to stop, the rename is tried again.
  let asked = 0;
  const replaced = await install.installBinary(
    options(next, "1.0.1", {
      retryMs: 8000,
      shutdown: async () => {
        asked += 1;
        await client.rpc("shutdown");
      },
    }),
  );
  assert.equal(replaced.action, "copied", logged.join("\n"));
  assert.deepEqual(readFileSync(installed), readFileSync(next), "the new program is in place");
  assert.equal(readFileSync(join(root, "bin", "version"), "utf8").trim(), "1.0.1");
  assert.deepEqual(
    readdirSync(join(root, "bin")).sort(),
    // <root>/bin/lemon[.exe] is the host binary under its command name (section 21.1).
    [WINDOWS ? "lemon-host.exe" : "lemon-host", WINDOWS ? "lemon.exe" : "lemon", "version"].sort(),
    "no temporary file is left in <root>/bin",
  );
  if (WINDOWS) {
    assert.equal(asked, 1, "the running host was asked to stop once");
    await exited;
    assert.ok(
      logged.some((l) => l.includes("Asking the running host to stop")),
      logged.join("\n"),
    );
  } else {
    // A running program can be replaced here: no shutdown is needed, the host keeps running.
    assert.equal(asked, 0);
    assert.equal(running.exitCode, null);
    await client.rpc("shutdown");
    await exited;
  }
});

test(
  "a host that does not stop keeps the old program, and nothing is left behind",
  { skip: !WINDOWS && "a running program can always be replaced here" },
  async (t) => {
    const clean = cleanup(t);
    const base = clean.dir(scratch("host-stays"));
    const root = join(base, "root");
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const { install, paths } = extensionCode();
    const logged = [];
    const options = (bundled, version, extra = {}) => ({
      bundled,
      root,
      version,
      platform: process.platform,
      log: (line) => logged.push(line),
      shutdown: async () => {},
      ...extra,
    });
    await install.installBinary(options(binary, "1.0.0"));
    const installed = paths.installedBinary(root, process.platform);
    const holder = spawn(installed, ["serve", "--root", root], {
      windowsHide: true,
      stdio: "ignore",
      env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
    });
    const exited = once(holder, "exit");
    clean.host({
      stop: async () => {
        if (holder.exitCode === null && !holder.signalCode) holder.kill();
        await exited;
      },
    });
    const client = await connected(root);
    clean.host({ stop: () => client.close() });
    const before = readFileSync(installed);
    const cli = install.installedCli(root, process.platform);
    const cliBefore = readFileSync(cli);
    const next = variant(join(base, "next.exe"), "never installed");
    // The shutdown does nothing, so the program stays in use for the whole retry time.
    const result = await install.installBinary(options(next, "1.0.1", { retryMs: 600 }));
    assert.equal(result.action, "failed");
    assert.ok(
      logged.some((l) => l.includes("Keeping the old one")),
      logged.join("\n"),
    );
    assert.deepEqual(readFileSync(installed), before, "the old program is untouched");
    assert.deepEqual(readFileSync(cli), cliBefore, "the lemon command is the old program too");
    assert.equal(readFileSync(join(root, "bin", "version"), "utf8").trim(), "1.0.0");
    const files = readdirSync(join(root, "bin"));
    assert.deepEqual(
      files.filter((name) => name.endsWith(".tmp")),
      [],
      "the staged copy was removed",
    );
    assert.deepEqual(
      files.sort(),
      // The host binary, the lemon command beside it (section 21.1) and the version file.
      ["lemon-host.exe", "lemon.exe", "version"],
      "<root>/bin holds the host, the lemon command and the version, nothing else",
    );
    assert.ok(await client.rpc("hello"), "the old host still answers");
  },
);

test("the extension starts a detached host from a root with a space and a non-ASCII letter", async (t) => {
  const clean = cleanup(t);
  const base = clean.dir(scratch("host-start"));
  const root = join(base, "LEMON Ö root");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const { client, install, serve } = extensionCode();
  const installed = await install.installBinary({
    bundled: binary,
    root,
    version: "1.0.0",
    platform: process.platform,
    log: () => {},
    shutdown: async () => {},
  });
  assert.equal(installed.action, "copied");
  // The same call as the extension makes after `lemon-host client` exits with code 5. Its
  // environment is this process's, with external agents off as for every test host.
  await serve.startServe(
    client.hostCommand(installed.binary, ["serve", "--root", root], process.execPath, {
      ...process.env,
      LEMON_EXTERNAL_PROVIDERS: "off",
    }),
  );
  const link = await connected(root);
  clean.host({
    stop: async () => {
      await link.rpc("shutdown").catch(() => undefined);
      await link.close();
      // The host is not our child: wait until nothing answers any more.
      await waitFor(
        async () => {
          const probe = new Client(root);
          const answered = await probe.rpc("hello").then(
            () => true,
            () => false,
          );
          await probe.close();
          return !answered;
        },
        { label: "the host to stop" },
      );
    },
  });
  const hello = await link.rpc("hello");
  assert.ok(hello.methods.includes("journal.record"));
  assert.equal(hello.os, process.platform === "win32" ? "windows" : process.platform);
});

test("a first save in a checkout with core.autocrlf is one changed line, not a changed file", async (t) => {
  const clean = cleanup(t);
  const base = clean.dir(scratch("crlf"));
  const root = join(base, "root");
  const repo = join(base, "repo");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  mkdirSync(join(repo, "src"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "core.autocrlf", "true");
  const file = join(repo, "src", "crlf.txt");
  // Git for Windows stores LF in the blob and checks out CR LF.
  writeFileSync(file, "one\ntwo\nthree\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "Initial synthetic commit");
  assert.equal(git(repo, "show", "HEAD:src/crlf.txt").includes("\r"), false);
  const saved = "one\r\nTWO\r\nthree\r\n";
  writeFileSync(file, saved);
  const host = clean.host(await serve(root));
  assert.deepEqual(
    await host.client.rpc("journal.record", {
      source: "vscode",
      payload: { root: repo, path: "src/crlf.txt", text: saved },
    }),
    { stored: 1 },
  );
  const workspace = await host.client.rpc("journal.open", { root: repo });
  const edit = (await allEvents(host.client, workspace.id)).find((e) => e.kind === "edit");
  assert.deepEqual([edit.detail.added, edit.detail.removed], [1, 1]);
  const blame = await host.client.rpc("journal.blame", {
    workspace: workspace.id,
    tree: "",
    path: "src/crlf.txt",
    text: saved,
  });
  assert.deepEqual(
    blame.ranges.map((r) => [r.start, r.end, r.actor]),
    [[2, 2, "person"]],
  );
});
