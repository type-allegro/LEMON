// Connect and Disconnect through the face the window and the uninstaller use (docs/desktop.md
// sections 4.1 to 4.3 and 18.4), over the files of a home folder, with stand-ins for the agents.
import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { TOOLS, USED, assertConnected, forward, place, writeUsed } from "./support.mjs";
import { trustTables } from "./trust.mjs";

const sha = (text) => createHash("sha256").update(text).digest("hex");
const byAgent = (agents) => Object.fromEntries(agents.map((state) => [state.agent, state]));

test("a home where no agent ever ran: Connect makes the folders, Disconnect takes all away", async (t) => {
  const s = place(t).install();
  const app = s.face();
  assert.equal((await app.agents()).length, 3);
  const { agents, failed } = await app.connect(TOOLS);
  assert.deepEqual(failed, []);
  assertConnected(agents);
  assert.deepEqual(readdirSync(s.home).sort(), [".claude", ".claude.json", ".codex", ".cursor"]);
  const out = await app.disconnect(TOOLS);
  assert.deepEqual(out.failed, []);
  assert.ok(out.agents.every(({ connected }) => connected === "no"));
  assert.deepEqual(s.snapshot(), {});
});

test("a used home: twice Connect changes no byte, and every byte comes back in any order", async (t) => {
  const s = place(t).install();
  writeUsed(s);
  const then = s.snapshot();
  const app = s.face();
  assertConnected((await app.connect(TOOLS)).agents);
  const mid = s.snapshot(s.base);
  assert.notDeepEqual(s.snapshot(), then);
  const second = await app.connect(TOOLS);
  assert.deepEqual(second.failed, []);
  const again = s.snapshot(s.base);
  for (const name of ["claude", "codex", "cursor-agent"]) delete again[`programs/${name}.log`];
  for (const name of ["claude", "codex", "cursor-agent"]) delete mid[`programs/${name}.log`];
  assert.deepEqual(again, mid);
  for (const tool of ["cursor", "claude-code", "codex"])
    assert.deepEqual((await app.disconnect([tool])).failed, []);
  assert.deepEqual(s.snapshot(), then);
});

test("files that are empty, blank, or have a byte order mark, tabs and CRLF", async (t) => {
  const s = place(t).install();
  s.write(s.at(".claude", "settings.json"), "");
  s.write(s.at(".claude.json"), "\r\n");
  s.write(s.at(".codex", "hooks.json"), "\ufeff");
  s.write(s.at(".codex", "config.toml"), "");
  s.write(s.at(".cursor", "hooks.json"), "{}");
  s.write(s.at(".cursor", "mcp.json"), '\ufeff{\r\n\t"mcpServers": {}\r\n}');
  const then = s.snapshot();
  const app = s.face();
  assertConnected((await app.connect(TOOLS)).agents);
  const text = s.read(s.at(".cursor", "mcp.json"));
  assert.ok(
    text.startsWith('\ufeff{\r\n\t"mcpServers": {\r\n\t\t"lemonade": {\r\n\t\t\t"command"'),
  );
  assert.doesNotMatch(text, /[^\r]\n/);
  assert.deepEqual((await app.disconnect(TOOLS)).failed, []);
  assert.deepEqual(s.snapshot(), then);
});

/** The reason of a failure, and the code by which the window says it again in another language. */
const UNREADABLE = {
  reason: "LEMON cannot read this file. Fix it, then try again.",
  ...{ code: "connect.problem.unreadable", args: { code: "" } },
};
const READ_ONLY = {
  reason: "This file is read-only. Make it writable, then try again.",
  ...{ code: "connect.problem.readOnly", args: { code: "" } },
};

test("a file that fails is named with its reason, and all others are done", async (t) => {
  const s = place(t).install();
  s.write(s.at(".claude", "settings.json"), "{ this is no JSON");
  const config = s.write(s.at(".codex", "config.toml"), "a = 1\n");
  chmodSync(config, 0o444);
  s.write(s.at(".cursor", "mcp.json"), '{ // no comments here\n "mcpServers": {} }');
  const then = s.snapshot();
  const app = s.face();
  const { agents, failed } = await app.connect(TOOLS);
  const at = (...parts) => join("~", ...parts);
  assert.deepEqual(failed, [
    {
      agent: "claude-code",
      path: at(".claude", "settings.json"),
      ...UNREADABLE,
      repair: "open",
      line: 1,
    },
    { agent: "codex", path: at(".codex", "config.toml"), ...READ_ONLY, repair: "writable" },
    { agent: "cursor", path: at(".cursor", "mcp.json"), ...UNREADABLE, repair: "open", line: 1 },
  ]);
  assert.deepEqual(
    agents.map(({ connected }) => connected),
    ["part", "part", "part"],
  );
  // The state says the same of the same files.
  const problems = agents.flatMap(({ folders }) => folders.flatMap(({ files }) => files));
  assert.deepEqual(
    problems.filter(({ problem }) => problem).map(({ path, problem }) => [path, problem]),
    failed.map(({ path, reason }) => [path, reason]),
  );
  assert.equal(s.json(s.at(".claude.json")).mcpServers.lemonade.command, s.program);
  assert.deepEqual((await app.disconnect(TOOLS)).failed, []);
  assert.deepEqual(s.snapshot(), then);
});

test("nothing is written for an agent that is not there, and it is said", async (t) => {
  const s = place(t).install(["codex"]);
  const app = s.face();
  const { agents, failed } = await app.connect(TOOLS);
  assert.deepEqual(
    failed.map(({ agent, path, reason }) => [agent, path, reason]),
    [
      ["claude-code", join("~", ".claude")],
      ["cursor", join("~", ".cursor")],
    ].map((one) => [...one, "This agent is not installed. Install it, then try again."]),
  );
  assert.deepEqual(readdirSync(s.home), [".codex"]);
  const { "claude-code": claude, codex } = byAgent(agents);
  assert.deepEqual([claude.version, claude.connected, claude.folders], [null, "no", []]);
  assert.equal(codex.connected, "yes");
  assert.deepEqual((await app.disconnect(TOOLS)).failed, []);
});

test("every settings folder is connected, and one that is there twice by a link once", async (t) => {
  const s = place(t).install();
  const folders = ["two 둘", "three", "four"].map((name) => join(s.base, "settings", name));
  for (const folder of folders) mkdirSync(folder, { recursive: true });
  const [own, called, seen] = folders;
  mkdirSync(s.at(".claude"));
  // The default Codex folder is a link to the one the variable names.
  symlinkSync(own, s.at(".codex"), "junction");
  const call = { v: 1, agent: "claude-code", conversation: "c", called: 1, times: 1 };
  const calls = join(s.root, "calls", "claude-code");
  s.write(join(calls, "a.json"), JSON.stringify({ ...call, config: called }));
  s.write(join(calls, "b.json"), JSON.stringify({ ...call, config: join(s.base, "gone") }));
  // Fake processes: a Claude Code of this person with a folder of its own.
  const proc = join(s.base, "proc");
  s.write(join(proc, "41", "comm"), "claude\n");
  s.write(join(proc, "41", "environ"), `A=1\0CLAUDE_CONFIG_DIR=${seen}\0`);
  const env = { ...s.env, CLAUDE_CONFIG_DIR: own, CODEX_HOME: own };
  const app = s.face({ env, proc });
  const { agents, failed } = await app.connect(TOOLS);
  assert.deepEqual(failed, []);
  assertConnected(agents);
  const { "claude-code": claude, codex } = byAgent(agents);
  assert.deepEqual(
    claude.folders.map(({ path }) => path),
    [join("~", ".claude"), own, seen, called],
  );
  assert.deepEqual(
    codex.folders.map(({ path }) => path),
    [join("~", ".codex")],
  );
  // The server is in the home folder for the default folder, and in every named one.
  for (const file of [s.at(".claude.json"), ...folders.map((f) => join(f, ".claude.json"))])
    assert.equal(s.json(file).mcpServers.lemonade.command, s.program, file);
  assert.equal(existsSync(s.at(".claude", ".claude.json")), false);
  // The sign-in is asked for each folder as the person would run the agent there.
  const asked = s.runs("claude").filter(([args]) => args === "auth status");
  assert.deepEqual(asked.map(([, folder]) => folder).sort(), [null, own, seen, called].sort());
  assert.deepEqual((await app.disconnect(TOOLS)).failed, []);
  for (const folder of folders) assert.deepEqual(readdirSync(folder), []);
  assert.equal(realpathSync(s.at(".codex")), realpathSync(own));
});

test("a file that is a link stays one", async (t) => {
  const s = place(t).install();
  const text = USED[".codex/config.toml"];
  const target = s.write(join(s.base, "dotfiles", "config.toml"), text);
  mkdirSync(s.at(".codex"));
  try {
    symlinkSync(target, s.at(".codex", "config.toml"));
  } catch (error) {
    if (error.code === "EPERM") return t.skip("This Windows makes no links to files.");
    throw error;
  }
  const app = s.face();
  assertConnected((await app.connect(["codex"])).agents, ["codex"]);
  assert.match(s.read(target), /mcp_servers\.lemonade/);
  assert.equal(realpathSync(s.at(".codex", "config.toml")), realpathSync(target));
  assert.deepEqual((await app.disconnect(["codex"])).failed, []);
  assert.equal(s.read(target), text);
});

/** `.claude.json` of somebody with many projects, as Claude Code writes it. */
const manyProjects = () => {
  const projects = {};
  for (let i = 0; i < 200; i++)
    projects[`/home/ann/code/project ${i}`] = {
      allowedTools: ["Bash(npm test)", "Edit"],
      mcpServers: i % 9 ? {} : { other: { command: "x" } },
      history: Array.from({ length: 40 }, (_, n) => ({ display: `do ${n} ✓`, pasted: {} })),
    };
  return JSON.stringify({ numStartups: 7, projects }, null, 2);
};

test("200 projects in .claude.json stay as they are, also while Claude Code runs", async (t) => {
  const s = place(t).install();
  const text = manyProjects();
  const file = s.write(s.at(".claude.json"), text);
  const app = s.face();
  await app.connect(["claude-code"]);
  const { mcpServers, ...rest } = s.json(file);
  assert.deepEqual(rest, JSON.parse(text));
  assert.deepEqual(Object.keys(mcpServers), ["lemonade"]);
  // Claude Code counts its start and writes the file in between.
  s.write(file, s.read(file).replace('"numStartups": 7', '"numStartups": 8'));
  await app.disconnect(["claude-code"]);
  assert.equal(s.read(file), text.replace('"numStartups": 7', '"numStartups": 8'));
});

test("Disconnect after the person edited every file keeps the edits and nothing of LEMON", async (t) => {
  const s = place(t).install();
  writeUsed(s);
  const app = s.face();
  await app.connect(TOOLS);
  for (const path of Object.keys(USED)) {
    const file = s.at(...path.split("/"));
    const text = s.read(file);
    s.write(file, path.endsWith(".toml") ? "new = 1\n" + text : text.replace("{", '{ "new": 1,'));
  }
  assert.deepEqual((await app.disconnect(TOOLS)).failed, []);
  for (const [path, text] of Object.entries(USED)) {
    const want = path.endsWith(".toml") ? "new = 1\n" + text : text.replace("{", '{ "new": 1,');
    assert.equal(s.read(s.at(...path.split("/"))), want, path);
  }
});

test("disconnectAll leaves no name of LEMON, whatever was lost, and runs no agent", async (t) => {
  const s = place(t).install();
  writeUsed(s);
  const other = join(s.base, "other settings");
  const gone = join(s.base, "gone settings");
  for (const folder of [other, gone]) mkdirSync(folder);
  await s.face().connect(TOOLS);
  for (const CLAUDE_CONFIG_DIR of [other, gone])
    await s.face({ env: { ...s.env, CLAUDE_CONFIG_DIR } }).connect(["claude-code"]);
  // A project with Cursor's rule, as the hook writes and notes it.
  const project = join(s.base, "project 하나");
  const rule = s.write(join(project, ".cursor", "rules", "lemonade.mdc"), "the lemonade guide\n");
  const exclude = s.write(
    join(project, ".git", "info", "exclude"),
    "*.log\n/.cursor/rules/lemonade.mdc\n",
  );
  const note = {
    path: rule,
    sha256: sha(s.read(rule)),
    exclude,
    line: "/.cursor/rules/lemonade.mdc",
  };
  s.write(
    join(s.root, "connect", "cursor", "rules", "0123456789abcdef.json"),
    JSON.stringify(note),
  );
  // The records of Codex are lost, one folder is gone, the variable of the other is not set any
  // more, and Claude Code was removed.
  rmSync(join(s.root, "connect", "codex"), { recursive: true });
  rmSync(gone, { recursive: true });
  unlinkSync(join(s.bin, process.platform === "win32" ? "claude.cmd" : "claude"));
  const runs = s.runs("codex").length;
  const app = s.face();
  assert.deepEqual(await app.disconnectAll(), []);
  assert.equal(s.runs("codex").length, runs);
  for (const folder of [s.home, other, project])
    for (const [path, bytes] of Object.entries(s.snapshot(folder)))
      assert.doesNotMatch(`${path} ${bytes}`, /lemonade/i);
  assert.deepEqual(readdirSync(other), []);
  assert.equal(s.read(exclude), "*.log\n");
  assert.equal(existsSync(join(project, ".cursor")), false);
  for (const path of Object.keys(USED)) assert.ok(existsSync(s.at(...path.split("/"))), path);
  for (const tool of TOOLS) {
    const records = join(s.root, "connect", tool);
    const left = existsSync(records) ? readdirSync(records, { recursive: true }) : [];
    assert.deepEqual(
      left.filter((name) => name.endsWith(".json")),
      [],
    );
  }
  assert.deepEqual(await app.disconnectAll(), []);
});

test("disconnectAll names what it could not change", async (t) => {
  const s = place(t).install(["cursor-agent"]);
  await s.face().connect(["cursor"]);
  const file = s.at(".cursor", "mcp.json");
  chmodSync(file, 0o444);
  assert.deepEqual(await s.face().disconnectAll(), [
    { agent: "cursor", path: join("~", ".cursor", "mcp.json"), ...READ_ONLY },
  ]);
  chmodSync(file, 0o644);
  assert.deepEqual(await s.face().disconnectAll(), []);
  assert.deepEqual(s.snapshot(), {});
});

test("two changes that are asked for at once run one after the other", async (t) => {
  const s = place(t).install();
  writeUsed(s);
  const then = s.snapshot();
  const app = s.face();
  // A Disconnect that did not wait would find nothing to take away yet.
  await Promise.all([app.connect(TOOLS), app.disconnect(TOOLS)]);
  assert.deepEqual(s.snapshot(), then);
  const [, , last] = await Promise.all([
    app.connect(TOOLS),
    app.disconnect(["codex"]),
    app.connect(["codex", "cursor"]),
    app.keep(),
  ]);
  assertConnected(last.agents);
  await app.disconnect(TOOLS);
  assert.deepEqual(s.snapshot(), then);
});

test("a program outside the data folder is told where the folder is", async (t) => {
  const s = place(t).install();
  const program = join(s.base, "build", "lemonade-host");
  const app = s.face({ program });
  await app.connect(TOOLS);
  const root = forward(s.root);
  const { command, args } = s.json(s.at(".claude.json")).mcpServers.lemonade;
  assert.deepEqual([command, args], [forward(program), ["mcp", "--root", root]]);
  const [group] = s.json(s.at(".claude", "settings.json")).hooks.SessionEnd;
  assert.deepEqual(group.hooks[0].args, ["hook", "claude-code", "--root", root]);
  const hooks = s.read(s.at(".codex", "hooks.json"));
  assert.ok(hooks.includes(`hook codex --root \\"${root}\\"`), hooks);
  // The installed program takes these entries over, in their place.
  assertConnected((await s.face().connect(TOOLS)).agents);
  assert.ok(!s.read(s.at(".codex", "hooks.json")).includes("--root"));
  await s.face().disconnect(TOOLS);
  assert.deepEqual(s.snapshot(), {});
});

// ---- keep -----------------------------------------------------------------------------------

/** Connects as an older LEMON did: with another path, and with a skill text of its own. */
async function connectOlder(s) {
  const texts = join(s.base, "older texts");
  for (const name of ["skill.md", "skill-cursor.md", "guide.md"])
    s.write(join(texts, name), `an older ${name} {guide}\n`);
  await s.face({ program: join(s.base, "old", "lemonade-host"), texts }).connect(TOOLS);
}

test("keep changes nothing when all is as it should be, and starts no process", async (t) => {
  const s = place(t).install();
  writeUsed(s);
  await s.face().connect(TOOLS);
  const then = s.snapshot(s.base);
  assert.deepEqual(await s.face().keep(), []);
  assert.deepEqual(s.snapshot(s.base), then);
});

test("keep writes nothing for an agent that is not connected", async (t) => {
  const s = place(t).install();
  writeUsed(s);
  s.write(s.at(".codex", "skills", "lemon", "SKILL.md"), "mine\n");
  const then = s.snapshot(s.base);
  assert.deepEqual(await s.face().keep(), []);
  assert.deepEqual(s.snapshot(s.base), then);
});

test("keep writes a missing skill again and renews what an older version wrote", async (t) => {
  const s = place(t).install();
  writeUsed(s);
  const then = s.snapshot();
  await s.face().connect(TOOLS);
  const now = s.snapshot();
  await s.face().disconnect(TOOLS);
  assert.deepEqual(s.snapshot(), then);

  await connectOlder(s);
  assert.notDeepEqual(s.snapshot(), now);
  rmSync(s.at(".cursor", "skills"), { recursive: true });
  assert.deepEqual(await s.face().keep(), []);
  assert.deepEqual(s.snapshot(), now);
  await s.face().disconnect(TOOLS);
  assert.deepEqual(s.snapshot(), then);
});

test("the hook of Codex gets a longer limit only while Until I answer is chosen", async (t) => {
  const s = place(t).install();
  const hooks = s.at(".codex", "hooks.json");
  const config = s.at(".codex", "config.toml");
  // What the host writes when the person chooses a time (docs/desktop.md section 4.5).
  const choose = (waitMs) =>
    s.write(join(s.root, "settings.json"), JSON.stringify({ v: 1, codex: { waitMs } }));
  const limits = () =>
    Object.entries(s.json(hooks).hooks).map(([event, [group]]) => [event, group.hooks[0].timeout]);
  const trust = async () => byAgent(await s.face().agents()).codex.trust;
  await s.face().connect(TOOLS);
  const usual = s.snapshot();
  assert.deepEqual(limits(), [
    ["UserPromptSubmit", 10],
    ["PermissionRequest", 600],
    ["SessionStart", 10],
    ["SessionEnd", 3],
  ]);
  for (const waitMs of [30_000, 60_000, 120_000, 300_000, 540_000]) {
    choose(waitMs);
    assert.deepEqual((await s.face().connect(["codex"])).failed, []);
    assert.deepEqual(await s.face().keep(), []);
    assert.deepEqual(s.snapshot(), usual, `${waitMs}: nothing that Codex would ask about`);
  }
  s.write(config, s.read(config) + "\n" + trustTables(hooks).join("\n"));
  assert.equal(await trust(), "ok");

  // Choosing alone writes nothing. Connect of Codex renews the one entry, and Codex asks about it.
  choose(86_400_000);
  const files = Object.keys(s.snapshot());
  const before = s.snapshot();
  assert.equal(byAgent(await s.face().agents()).codex.connected, "part");
  const { agents, failed } = await s.face().connect(["codex"]);
  assert.deepEqual([failed, byAgent(agents).codex.connected], [[], "yes"]);
  assert.deepEqual(limits()[1], ["PermissionRequest", 86_400]);
  const after = s.snapshot();
  assert.deepEqual(
    files.filter((name) => after[name] !== before[name]),
    [".codex/hooks.json"],
  );
  assert.equal(byAgent(agents).codex.trust, "needed");
  // Another hook of the app that ran since says nothing of this one.
  const calls = join(s.root, "calls", "codex");
  const call = { v: 1, agent: "codex", conversation: "c", cwd: "/w", config: null, by: "hook" };
  s.write(join(calls, "c.json"), JSON.stringify({ ...call, called: Date.now() + 1000, times: 1 }));
  assert.equal(await trust(), "needed");

  // A start of the window renews it as well, back to the usual one that is trusted already.
  choose(60_000);
  assert.deepEqual(await s.face().keep(), []);
  assert.deepEqual(limits()[1], ["PermissionRequest", 600]);
  assert.equal(await trust(), "ok");

  // Disconnect takes out what Codex noted of the longer one also when it is not chosen any more.
  const [, short] = trustTables(hooks);
  choose(86_400_000);
  await s.face().connect(["codex"]);
  s.write(config, s.read(config).replace(short, trustTables(hooks)[1]));
  assert.equal(await trust(), "ok");
  choose(60_000);
  await s.face().disconnect(TOOLS);
  assert.deepEqual(s.snapshot(), {});
});

test("keep does not write again what the person changed or removed", async (t) => {
  const s = place(t).install();
  await s.face().connect(TOOLS);
  const settings = s.at(".claude", "settings.json");
  const doc = s.json(settings);
  delete doc.hooks.SessionEnd;
  doc.hooks.SessionStart[0].hooks[0].timeout = 77;
  s.write(settings, JSON.stringify(doc));
  const mcp = s.write(s.at(".cursor", "mcp.json"), '{ "mcpServers": {} }');
  const config = s.at(".codex", "config.toml");
  s.write(config, s.read(config).replace("86400", "60"));
  const then = s.snapshot();
  assert.deepEqual(await s.face().keep(), []);
  assert.deepEqual(s.snapshot(), then);
  // The person's Connect does.
  const { agents } = await s.face().connect(TOOLS);
  assertConnected(agents);
  assert.equal(s.json(mcp).mcpServers.lemonade.command, s.program);
});

test("keep looks after a folder that only a record names, and leaves broken files alone", async (t) => {
  const s = place(t).install();
  const folder = join(s.base, "named");
  mkdirSync(folder);
  await s.face({ env: { ...s.env, CODEX_HOME: folder } }).connect(["codex"]);
  const skill = join(folder, "skills", "lemon", "SKILL.md");
  rmSync(skill);
  const config = s.write(join(folder, "config.toml"), "a = = 1\n");
  assert.deepEqual(await s.face().keep(), []);
  assert.equal(existsSync(skill), true);
  assert.equal(s.read(config), "a = = 1\n");
  // A folder that is gone is not made again.
  renameSync(folder, folder + " moved");
  assert.deepEqual(await s.face().keep(), []);
  assert.equal(existsSync(folder), false);
});

test("keep takes less than 50 ms with 200 projects and all agents connected", async (t) => {
  const s = place(t).install();
  s.write(s.at(".claude.json"), manyProjects());
  await s.face().connect(TOOLS);
  const times = [];
  for (let i = 0; i < 7; i++) {
    const app = s.face();
    const began = performance.now();
    await app.keep();
    times.push(performance.now() - began);
  }
  times.sort((a, b) => a - b);
  t.diagnostic(`keep: ${times.map((time) => time.toFixed(1)).join(" ")} ms`);
  // The first of a process compiles its code; other work of a busy computer is not counted.
  assert.ok(times[1] < 50, `${times}`);
});
