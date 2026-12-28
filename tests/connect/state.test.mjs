// What the window is told of each agent (docs/desktop.md sections 4.5 and 4.7), from stand-ins that
// answer, fail, or do not answer, and the guard that keeps these tests from the real ones.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setLanguage } from "../../ui/l10n/index.ts";
import { CLOSED } from "./guard.ts";
import { TOOLS, WINDOWS, place } from "./support.mjs";
import { standIn } from "./standin.ts";
import { trustTables } from "./trust.mjs";

const brief = (agents) =>
  Object.fromEntries(agents.map((a) => [a.agent, [a.version, a.signedIn, a.connected]]));

test("versions and sign-ins come from the commands, once a minute", async (t) => {
  const s = place(t).install();
  const app = s.face();
  const [first, same] = await Promise.all([app.agents(), app.agents()]);
  assert.deepEqual(brief(first), {
    "claude-code": ["2.1.210", "yes", "no"],
    codex: ["0.180.0", "yes", "no"],
    cursor: ["2026.12.04-a1b2c3d", "yes", "no"],
  });
  assert.deepEqual(same, first);
  await app.connect(TOOLS);
  await app.agents();
  for (const [name, status] of [
    ["claude", "auth status"],
    ["codex", "login status"],
    ["cursor-agent", "status"],
  ])
    assert.deepEqual(
      s
        .runs(name)
        .map(([args]) => args)
        .sort(),
      ["--version", status],
      name,
    );
  // No answer with the name of an account is kept or shown.
  assert.doesNotMatch(JSON.stringify(first), /example\.invalid/);
});

test("keep and disconnectAll ask no command", async (t) => {
  const s = place(t).install();
  await s.face().keep();
  await s.face().disconnectAll();
  for (const name of ["claude", "codex", "cursor-agent"]) assert.deepEqual(s.runs(name), []);
});

test("connecting one agent asks the others only when nobody did before", async (t) => {
  const s = place(t).install();
  const app = s.face();
  await app.connect(["codex"]);
  await app.disconnect(["codex"]);
  assert.equal(s.runs("cursor-agent").length, 2);
});

test("a command that fails or is too slow is unknown, never a no", async (t) => {
  const s = place(t).install(undefined, {
    claude: { "auth status": { out: "error: unknown command\n", code: 1 } },
    codex: { "--version": { code: 1 }, "login status": { err: "Not logged in\n", code: 1 } },
    "cursor-agent": {
      "--version": { out: "1.2.3\n", wait: 20_000 },
      status: { out: "Not logged in\n", wait: 20_000 },
    },
  });
  const began = Date.now();
  assert.deepEqual(brief(await s.face().agents()), {
    "claude-code": ["2.1.210", "unknown", "no"],
    codex: ["", "no", "no"],
    cursor: ["", "unknown", "no"],
  });
  assert.ok(Date.now() - began < 9000);
});

test("only the editor of Cursor is there: its version, and a sign-in nobody can tell", async (t) => {
  const s = place(t);
  standIn(s.bin, "cursor", 'console.log("3.4.1\\n0123abcd\\nx64");');
  const { cursor } = Object.fromEntries((await s.face().agents()).map((a) => [a.agent, a]));
  assert.deepEqual([cursor.version, cursor.signedIn], ["3.4.1", "unknown"]);
  assert.deepEqual(
    cursor.folders.map(({ path }) => path),
    [join("~", ".cursor")],
  );
  await assert.rejects(s.face().signIn("cursor"), /not installed/);
});

test("an agent in a usual place is found without a PATH", async (t) => {
  const s = place(t).install(["codex"]);
  const env = { ...s.env, PATH: "" };
  const version = async (usual) => (await s.face({ env, usual }).agents())[1].version;
  assert.equal(await version([]), null);
  assert.equal(await version([s.bin]), "0.180.0");
});

test("the trust of Codex: needed after Connect, ok with the record or after a hook ran", async (t) => {
  const s = place(t).install();
  const app = s.face();
  const trust = async () => (await app.agents()).find(({ agent }) => agent === "codex").trust;
  assert.equal(await trust(), "ok", "nothing to trust");
  await app.connect(["codex"]);
  assert.equal(await app.needsTrust(), true);
  const hooks = s.at(".codex", "hooks.json");
  const config = s.at(".codex", "config.toml");
  assert.equal(await trust(), "needed");

  // A call that a hook wrote after the file changed is the proof; one the agent ran is none.
  const call = s.write(join(s.root, "calls", "codex", "a.json"), "");
  const called = Math.ceil(statSync(hooks).mtimeMs) + 1000;
  const write = (more) => s.write(call, JSON.stringify({ v: 1, called, ...more }));
  write({ by: "command" });
  assert.equal(await trust(), "needed");
  write({ by: "hook", config: join(s.base, "elsewhere") });
  assert.equal(await trust(), "needed");
  write({ by: "hook", called: 1 });
  assert.equal(await trust(), "needed");
  write({ by: "hook" });
  assert.equal(await trust(), "ok");
  write({ by: "command" });

  // The record as Codex writes it when the person chose "Trust all".
  const plain = s.read(config);
  const state = trustTables(hooks);
  // While the window says that the trust is needed, the record alone is read (AgentWatch).
  assert.equal(await app.needsTrust(), true);
  s.write(config, `${plain}\n${state.join("\n")}`);
  assert.equal(await app.needsTrust(), false);
  assert.equal(await trust(), "ok");
  s.write(config, `${plain}\n${state.slice(1).join("\n")}`);
  assert.equal(await app.needsTrust(), true);
  assert.equal(await trust(), "needed");
  s.write(config, "a = = 1\n");
  assert.equal(await app.needsTrust(), false, "nobody knows");
  assert.equal(await trust(), "unknown");

  // LEMON never writes the trust. Disconnect takes that of its own hooks away, and no other.
  const other = `[hooks.state.${JSON.stringify(`${hooks}:stop:0:0`)}]\ntrusted_hash = "sha256:00"\n`;
  s.write(config, `${plain}\n${[...state, other].join("\n")}`);
  await app.connect(["codex"]);
  await app.disconnect(["codex"]);
  assert.equal(s.read(config).trim(), other.trim());

  // A file that Connect made and Codex noted the trust in goes as a whole.
  s.write(config, "");
  await app.disconnect(["codex"]);
  unlinkSync(config);
  await app.connect(["codex"]);
  s.write(config, `${s.read(config)}\n${state.join("\n")}`);
  assert.equal(await trust(), "ok");
  await app.disconnect(["codex"]);
  assert.equal(existsSync(config), false);
});

test("an open Cursor window has to be reloaded until a call came through the hook", async (t) => {
  const s = place(t).install();
  const app = s.face();
  const trust = async () => (await app.agents()).find(({ agent }) => agent === "cursor").trust;
  assert.equal(await trust(), "ok", "nothing of LEMON is there");
  await app.connect(["cursor"]);
  assert.equal(await trust(), "needed");

  const { mtimeMs } = statSync(s.at(".cursor", "hooks.json"));
  const call = s.write(join(s.root, "calls", "cursor", "a.json"), "");
  const write = (more) => s.write(call, JSON.stringify({ v: 1, called: mtimeMs + 1000, ...more }));
  write({ by: "command" });
  assert.equal(await trust(), "needed");
  write({ by: "hook", called: 1 });
  assert.equal(await trust(), "needed", "it ran before the last change of the file");
  write({ by: "hook" });
  assert.equal(await trust(), "ok");

  write({ by: "command" });
  await app.disconnect(["cursor"]);
  assert.equal(await trust(), "ok");
});

test("the sign-in of an agent that is not there is refused with a sentence", async (t) => {
  const app = place(t).face();
  await assert.rejects(app.signIn("codex"), {
    message: "This agent is not installed. Install it, then try again.",
  });
  setLanguage("ko");
  t.after(() => setLanguage("en"));
  await assert.rejects(app.signIn("codex"), {
    message: "설치되지 않은 에이전트입니다. 설치한 뒤 다시 시도하세요.",
  });
  for (const tool of TOOLS) assert.match(app.installPage(tool), /^https:\/\//);
});

test(
  "the sign-in opens in the first terminal there is, and asks again afterwards",
  {
    skip:
      WINDOWS || process.platform === "darwin"
        ? "Linux has many terminals to choose from; the one of Windows is tried in desktop/agents/signin.test.ts"
        : false,
  },
  async (t) => {
    const s = place(t).install();
    const app = s.face();
    await app.agents();
    await assert.rejects(app.signIn("codex"), /codex login/);
    // A terminal that runs the command it is given.
    standIn(
      s.bin,
      "konsole",
      `import { spawnSync } from "node:child_process";
       const [, program, ...args] = process.argv.slice(2);
       spawnSync(program, args, { stdio: "ignore" });`,
    );
    await app.signIn("codex");
    const logins = () => s.runs("codex").filter(([args]) => args === "login").length;
    for (let i = 0; i < 100 && logins() === 0; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(logins(), 1);
    await app.agents();
    assert.equal(s.runs("codex").filter(([args]) => args === "login status").length, 2);
  },
);

test("a test that reaches for the person's own files or programs fails", async () => {
  assert.ok(CLOSED.some((path) => path === join(homedir(), ".claude.json")));
  for (const path of CLOSED) {
    assert.throws(() => existsSync(path), /the person's own/);
    assert.throws(() => readFileSync(join(path, "x")), /the person's own/);
    assert.throws(() => readdirSync(path), /the person's own/);
    assert.throws(() => mkdirSync(join(path, "x")), /the person's own/);
    await assert.rejects(async () => readFile(join(path, "x")), /the person's own/);
  }
  for (const name of [
    "claude",
    "codex",
    "cursor",
    "cursor-agent",
    "/usr/bin/claude",
    "codex.exe",
  ]) {
    assert.throws(() => spawn(name, ["--version"]), /no stand-in/);
    assert.throws(() => spawnSync(name, ["--version"]), /no stand-in/);
  }
  const env = { LEMONADE_SCRIPT: "C:\\npm\\claude.cmd" };
  assert.throws(() => spawn("cmd.exe", [], { env }), /no stand-in/);
});
