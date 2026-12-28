// No console window appears, not even for a moment, whatever LEMON starts in the background
// (docs/desktop.md section 1): the host, the hook, the command `lemonade` and the MCP server run
// here without a console, as under an app with windows. There a program with a console gets a window
// of its own unless whoever starts it says no.
import assert from "node:assert/strict";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { standInAgents } from "../ext/support/standin.mjs";
import { startedBelow, watchConsoles } from "./consoles.mjs";
import {
  Client,
  ONLY_WINDOWS,
  attachWindow,
  binary,
  calledNow,
  cleanup,
  ensureHost,
  git,
  hook,
  makeRepo,
  runAlone,
  scratch,
  startHostAlone,
  waitFor,
  write,
} from "./support.mjs";

if (!ONLY_WINDOWS) ensureHost();

const CONVERSATION = "c0750001-0000-4000-8000-000000000001";
const FILES = {
  "package.json": JSON.stringify({ type: "module", scripts: { test: "node --test" } }),
  "src/total.mjs": "export const total = (list) => list.length;\n",
  "test/total.test.mjs": 'import { test } from "node:test";\ntest("one", () => {});\n',
};
/** The windows in a few words, for the message of a failed test. */
const said = (windows) =>
  windows.map(({ title, above }) => `${title} < ${above.map(({ name }) => name).join(" < ")}`);

/** Folders with a space and Korean letters, a project in them, and a host without a console. */
async function alone(t, env = {}) {
  const clean = cleanup(t);
  const root = join(clean.dir(scratch("consoles")), "내 폴더", "data");
  const { dir, repo } = makeRepo(FILES);
  clean.dir(dir);
  const pid = await startHostAlone(root, { env: { NODE_TEST_CONTEXT: undefined, ...env } });
  const client = new Client(root);
  clean.host({
    async stop() {
      await client.rpc("shutdown").catch(() => undefined);
      await client.close();
    },
  });
  // A host with nothing to do ends when no window is there.
  await attachWindow(t, root);
  return { clean, root, repo, client, pid };
}

test("the watcher sees a console that is there for a moment", { skip: ONLY_WINDOWS }, async (t) => {
  const watch = await watchConsoles(t);
  const script = (hidden) =>
    `require("node:child_process").spawnSync("git", ["--version"], { windowsHide: ${hidden} })`;
  const hides = await runAlone(process.execPath, ["-e", script(true)]);
  const shows = await runAlone(process.execPath, ["-e", script(false)]);
  const seen = await watch.stop();
  assert.deepEqual(said(startedBelow(seen, [hides.pid])), []);
  assert.equal(startedBelow(seen, [shows.pid]).length, 1);
});

test(
  "the host shows none for git, a check and what a tool did",
  { skip: ONLY_WINDOWS },
  async (t) => {
    const at = await alone(t);
    const { client, repo, root } = at;
    const watch = await watchConsoles(t);
    const started = [at.pid];
    const tell = async (name, phase, more) => {
      const args = ["record", "--root", root, "--source", "claude-code", "--phase", phase];
      const input = JSON.stringify(hook(CONVERSATION, name, repo, more));
      started.push((await runAlone(binary, args, { input })).pid);
    };
    const call = calledNow(root, CONVERSATION, repo);
    const project = (await client.rpc("call.open", { call })).project.id;
    await tell("SessionStart", "post", { source: "startup" });
    await tell("UserPromptSubmit", "post", { prompt: "Go on" });
    // What a command would remove is counted before it runs, by git itself.
    write(repo, "left/over.txt", "1\n");
    const clean = { tool_name: "Bash", tool_input: { command: "git clean -fdx" } };
    await tell("PreToolUse", "pre", clean);
    const edit = {
      tool_name: "Write",
      tool_input: { file_path: join(repo, "src/total.mjs"), content: "// new\n" },
    };
    await tell("PreToolUse", "pre", edit);
    write(repo, "src/total.mjs", "// new\n");
    await tell("PostToolUse", "post", { ...edit, tool_response: {} });
    git(repo, "add", "-A");
    await client.rpc("journal.map", { workspace: project, windowMs: 86_400_000 });
    await client.rpc("journal.blame", {
      workspace: project,
      tree: "",
      path: "src/total.mjs",
      text: "// new\n",
    });
    await client.rpc("flow.refresh", { workspace: project });
    await waitFor(
      async () =>
        (await client.rpc("flow.graph", { workspace: project, level: "file" })).indexing === null,
      { label: "the map" },
    );
    await client.rpc("app.changes", { project, since: 0 });
    const { event } = await client.rpc("check.run", { project, change: "check" });
    await waitFor(
      async () => {
        const { events } = await client.rpc("app.events", { project, kinds: ["check"] });
        return events.find(({ id, until }) => id === event && until !== null);
      },
      { label: "the end of the check", timeout: 30_000 },
    );
    assert.deepEqual(said(startedBelow(await watch.stop(), started)), []);
  },
);

test("the host shows none for agents that work in copies", { skip: ONLY_WINDOWS }, async (t) => {
  const agents = standInAgents();
  const config = join(agents.dir, "gitconfig");
  writeFileSync(config, "");
  const env = { ...agents.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1" };
  const at = await alone(t, env);
  at.clean.dir(agents.dir);
  for (const tool of ["claude", "codex"])
    agents.scenario(tool, [
      { expect: "user" },
      { write: { path: `${tool}.txt`, text: "synthetic\n" } },
      { result: "Done." },
    ]);
  const { client, repo } = at;
  const watch = await watchConsoles(t);
  const workspace = (await client.rpc("journal.open", { root: repo })).id;
  const { id: run } = await client.rpc("coderun.start", {
    workspace,
    title: "Two files",
    task: "Write two files",
    agents: [{ tool: "claude-code" }, { tool: "codex" }],
    verify: "git --version",
    command: "start",
  });
  await waitFor(async () => (await client.rpc("coderun.show", { run })).state === "verified", {
    timeout: 60_000,
    label: "the result",
  });
  const { digest, files } = await client.rpc("coderun.preview", { run });
  await client.rpc("coderun.approve", {
    run,
    digest,
    files: files.map(({ path }) => path),
    command: "apply",
  });
  assert.ok(existsSync(join(repo, "claude.txt")));
  assert.deepEqual(said(startedBelow(await watch.stop(), [at.pid])), []);
});

test("the window's main process shows none", { skip: ONLY_WINDOWS }, async (t) => {
  const clean = cleanup(t);
  const base = join(clean.dir(scratch("consoles")), "내 폴더");
  const [root, bin] = [join(base, "data"), join(base, "bin")];
  for (const folder of [root, bin]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(bin, "claude.cmd"), "@git --version\r\n");
  writeFileSync(
    join(bin, "slow.cmd"),
    `@"${process.execPath}" -e "setTimeout(() => {}, 9000)"\r\n`,
  );
  // Two kinds of editors: a script, and a command that is a program with a console.
  writeFileSync(join(bin, "code.cmd"), "@git --version\r\n");
  copyFileSync(binary, join(bin, "subl.exe"));
  const watch = await watchConsoles(t);
  const starts = fileURLToPath(new URL("starts.mjs", import.meta.url));
  const done = await runAlone(process.execPath, [starts, binary, root, bin]);
  assert.deepEqual(
    [done.stderr, JSON.parse(done.stdout)],
    [
      "",
      {
        program: 0,
        script: 0,
        slow: null,
        hello: "string",
        served: "boolean",
        editors: ["code", "subl"],
        licenses: true,
      },
    ],
  );
  assert.deepEqual(said(startedBelow(await watch.stop(), [done.pid])), []);
});

test("the command, the MCP server and the hook show none", { skip: ONLY_WINDOWS }, async (t) => {
  const clean = cleanup(t);
  const base = join(clean.dir(scratch("consoles")), "내 폴더");
  const { dir, repo } = makeRepo(FILES);
  clean.dir(dir);
  const watch = await watchConsoles(t);
  const started = [];
  const run = async (root, program, args, input) => {
    const done = await runAlone(program, args, { root, cwd: repo, input });
    started.push(done.pid);
    return done;
  };
  const stop = async (root) => {
    const client = new Client(root);
    started.push((await client.rpc("host.status")).pid ?? 0);
    await client.rpc("shutdown").catch(() => undefined);
    await client.close();
  };
  // Without a host the command and the server of the engine each start one.
  const command = join(base, "bin", "lemonade.exe");
  mkdirSync(join(base, "bin"), { recursive: true });
  copyFileSync(binary, command);
  const roots = [join(base, "of the command"), join(base, "of the server")];
  const status = await run(roots[0], command, ["status", "--root", roots[0]]);
  assert.equal(status.code, 0, status.stderr);
  await stop(roots[0]);
  const lines = [
    { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/list" },
  ].map((message) => JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  await run(roots[1], binary, ["mcp", "--root", roots[1]], lines.join(""));
  // The hook of a call starts the window's program, here one that has a console.
  const root = join(base, "of the hook");
  mkdirSync(root);
  const out = join(base, "started.txt");
  appendFileSync(out, "");
  const script = `require("node:fs").appendFileSync(${JSON.stringify(out)}, "started")`;
  const file = { v: 1, program: process.execPath, args: ["-e", script, "--"], version: "0.0.0" };
  writeFileSync(join(root, "app.json"), JSON.stringify({ ...file, at: Date.now() }));
  const call = hook(CONVERSATION, "UserPromptExpansion", repo, {
    transcript_path: join(base, "none.jsonl"),
    command_name: "lemon",
    command_args: "app",
    expansion_type: "slash_command",
  });
  await run(root, binary, ["hook", "claude-code"], JSON.stringify(call));
  assert.deepEqual(said(startedBelow(await watch.stop(), started)), []);
});

/**
 * The files of the host and of the setup that start programs in a way of their own, and the flag
 * that each of them gives so that no window appears.
 */
const OWN_WAY = {
  // The helper itself.
  "host/src/background.rs": /creation_flags\(CREATE_NO_WINDOW \| crate::job::outside\(\)\)/,
  // The host, detached.
  "host/src/cli/lemon/conn.rs": /creation_flags\(crate::launch::DETACH\)/,
  // The window's program, detached.
  "host/src/hook/start.rs": /CreateProcessW\([^;]*\bDETACHED_PROCESS\b/,
  // Git in a job.
  "host/src/journal/sources/batch.rs": /creation_flags\(CREATE_NO_WINDOW \| CREATE_SUSPENDED\)/,
  // The host, detached: DETACHED_PROCESS and a group of its own.
  "host/src/mcp/server.rs": /creation_flags\(0x0000_0208\)/,
  // Agents in a job.
  "host/src/provider.rs": /creation_flags\(CREATE_NO_WINDOW \| CREATE_SUSPENDED\)/,
  "host/src/session/process.rs": /creation_flags\(CREATE_NO_WINDOW \| CREATE_SUSPENDED\)/,
  // The host's own stand-in.
  "host/src/worker/launcher.rs": /creation_flags\(CREATE_NO_WINDOW\)/,
  // The program of an installation, and the command that removes it.
  "setup/src/system.rs": /creation_flags\(CREATE_NO_WINDOW\.0\)/,
};
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** The code of the host and of the setup without their tests, by the path of each file. */
const code = () =>
  ["host/src", "setup/src"].flatMap((folder) =>
    readdirSync(join(ROOT, folder), { recursive: true })
      .map((name) => `${folder}/${name.replaceAll("\\", "/")}`)
      // The stand-in agents belong to the tests too.
      .filter((name) => name.endsWith(".rs") && !/\/standin\/|\/(\w+_)?tests\.rs$/.test(name))
      .map((name) => {
        const text = readFileSync(join(ROOT, name), "utf8");
        return [name, text.split(/^#\[cfg\((?:test|all\(test, windows\))\)\]\nmod /m)[0]];
      }),
  );

test("programs are started through one helper, or with a flag against the window", () => {
  const starts = code().filter(([, text]) => /\bCommand::new\(/.test(text));
  assert.deepEqual(starts.map(([name]) => name).sort(), Object.keys(OWN_WAY).sort());
  for (const [name, text] of starts) assert.match(text, OWN_WAY[name], name);
  // `creation_flags` replaces the flags of the helper: whoever sets some names this one again.
  for (const [name, text] of code())
    for (const [call] of text.matchAll(/creation_flags\([^)]*\)/g))
      assert.match(call, /NO_WINDOW|DETACH|0x0000_0208/, `${name}: ${call}`);
});

test("the setup starts every program without a window, but for the app", () => {
  const [, text] = code().find(([name]) => name === "setup/src/system.rs");
  const calls = text.split(/(?=\bCommand::new\(windows|\.command\(program\))/).slice(1);
  const shown = calls.filter((call) => !call.split(";")[0].includes("CREATE_NO_WINDOW"));
  assert.equal(calls.length, 3);
  // The app has a window of its own and no console.
  assert.equal(shown.length, 1);
});
