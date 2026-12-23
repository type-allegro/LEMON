// The settings backup of the evidence runner's real mode (tests/ext/evidence/backup.mjs), on a fake
// HOME inside the worktree: a child process runs protect() as the runner does, changes the files the
// way Connect and the agents do, and then fails in the middle (an uncaught error, Ctrl+C, an
// unhandled rejection) or exits. Afterwards every file of the fake home must be what it was, byte
// for byte and mode for mode (.claude.json, which other sessions write meanwhile, keeps what they wrote
// and loses only the run's entries), files and folders made since must be gone, the Codex trust entry of
// the temporary workspace must be out of config.toml, the printed sha256 before and after must
// match, and the auth files must never have been read (they are mode 000 while the child runs) or
// copied. Nothing outside the fake home is touched.
//   node --test --test-concurrency=1 tests/ext/evidence/backup.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const { takeOut, withoutRun } = createRequire(import.meta.url)("./driver/shared.cjs");
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..", "..");
const scratch = join(repo, "test-results", "evidence-backup-test");
const AUTH_TEXT = "synthetic-credential-0f3c9a"; // what the fake auth files hold; it must never show up

/** Every file and folder below `dir`: relative path → sha256 and mode (folders: "dir"). */
function snapshot(dir) {
  const out = {};
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      const rel = relative(dir, path);
      const mode = lstatSync(path).mode & 0o777;
      if (entry.isDirectory()) {
        out[rel] = `dir ${mode.toString(8)}`;
        walk(path);
      } else {
        out[rel] =
          `${createHash("sha256").update(readFileSync(path)).digest("hex")} ${mode.toString(8)}`;
      }
    }
  };
  walk(dir);
  return out;
}

function put(path, text, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode });
  chmodSync(path, mode);
}

/** Claude Code's .claude.json as it writes it, two spaces and no newline at the end. */
function claudeJson({ startups, projects }) {
  return JSON.stringify({ numStartups: startups, theme: "dark", projects, userID: "u-1" }, null, 2);
}

/** A fake home with the agent files a person has before the run (some absent on purpose). */
function fakeHome(root, { custom }) {
  const home = join(root, "home");
  const claudeDir = custom ? join(home, "claude-config") : join(home, ".claude");
  const codexDir = custom ? join(home, "codex-home") : join(home, ".codex");
  const env = custom ? { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: codexDir } : {};
  put(
    custom ? join(claudeDir, ".claude.json") : join(home, ".claude.json"),
    claudeJson({
      startups: 3,
      projects: { "/work/expense-tracker": { hasTrustDialogAccepted: true } },
    }),
  );
  put(
    join(claudeDir, "settings.json"),
    '{\n  "permissions": { "allow": ["Bash(npm test)"] }\n}\n',
    0o600,
  );
  put(join(claudeDir, ".credentials.json"), `{"token":"${AUTH_TEXT}"}\n`, 0o600);
  put(
    join(codexDir, "config.toml"),
    'model = "gpt-6.3-astra"\n\n[projects."/work/expense-tracker"]\ntrust_level = "trusted"\n',
    0o600,
  );
  put(join(codexDir, "auth.json"), `{"tokens":{"access":"${AUTH_TEXT}"}}\n`, 0o600);
  put(join(codexDir, "skills", "lemon", "SKILL.md"), "# an older LEMON skill\n");
  put(join(home, ".cursor", "mcp.json"), '{"mcpServers":{}}\n');
  // Connect Cursor writes cli-config.json (section 4.14); it may hold the account's email, which is
  // backed up (and removed once restored) but never printed. Cursor's tokens are a file of their own.
  put(
    join(home, ".cursor", "cli-config.json"),
    '{"version":1,"permissions":{"allow":[]},"authInfo":{"email":"person@example.invalid"}}\n',
    0o600,
  );
  put(join(home, ".config", "cursor", "auth.json"), `{"accessToken":"${AUTH_TEXT}"}\n`, 0o600);
  // The person's git ignore file: in one half of the cases there is none, nor its folder.
  if (custom) put(join(home, ".config", "git", "ignore"), "*.swp\n");
  return {
    home,
    claudeDir,
    codexDir,
    env,
    auth: [
      join(claudeDir, ".credentials.json"),
      join(codexDir, "auth.json"),
      join(home, ".config", "cursor", "auth.json"),
    ],
  };
}

/** The child: protect() as the runner calls it, Connect-like changes, then `how` it ends. */
const CHILD = `
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentFiles, protect } from ${JSON.stringify(pathToFileURL(join(here, "backup.mjs")).href)};
const [home, backupDir, workspace, how, runFolder] = process.argv.slice(2);
const env = JSON.parse(process.env.FAKE_AGENT_ENV);
const claudeDir = env.CLAUDE_CONFIG_DIR || join(home, ".claude");
const codexDir = env.CODEX_HOME || join(home, ".codex");
const say = (line) => console.log(line);
say(\`Agent folders: Claude Code \${claudeDir}, Codex \${codexDir}, Cursor \${join(home, ".cursor")}\`);
const folders = [runFolder];
protect({ entries: agentFiles(env, home), dir: backupDir, home, folders, log: say, onSignal: () => say("stopping what the run started") });
// The copies hold no auth file's content (the auth files are mode 000 now: reading one would throw).
const copies = [];
const walk = (at) => { for (const e of readdirSync(at, { withFileTypes: true })) { const p = join(at, e.name); if (e.isDirectory()) walk(p); else copies.push(p); } };
walk(backupDir);
const leaked = copies.filter((p) => readFileSync(p, "utf8").includes(process.env.AUTH_TEXT));
say(\`backup copies checked: \${copies.length} files, \${leaked.length} with auth content\`);
// What Connect, the agents and Codex's trust prompt write.
writeFileSync(join(claudeDir, "settings.json"), '{"hooks":{"PreToolUse":[{"hooks":[{"type":"command","command":"lemon-host"}]}]}}\\n');
mkdirSync(join(claudeDir, "skills", "lemon"), { recursive: true });
writeFileSync(join(claudeDir, "skills", "lemon", "SKILL.md"), "# LEMON\\n");
writeFileSync(env.CLAUDE_CONFIG_DIR ? join(claudeDir, ".claude.json") : join(home, ".claude.json"), process.env.CLAUDE_JSON_DURING);
appendFileSync(join(codexDir, "config.toml"), \`\\n[projects."\${workspace}"]\\ntrust_level = "trusted"\\n\\n[mcp_servers.lemon]\\ncommand = "lemon-host"\\n\`);
writeFileSync(join(codexDir, "hooks.json"), '{"hooks":{}}\\n');
writeFileSync(join(codexDir, "skills", "lemon", "SKILL.md"), "# LEMON, newer\\n");
writeFileSync(join(codexDir, "skills", "lemon", "extra.md"), "more\\n");
rmSync(join(home, ".cursor", "mcp.json"));
mkdirSync(join(home, ".cursor", "rules"), { recursive: true });
writeFileSync(join(home, ".cursor", "rules", "lemon.mdc"), "LEMON rules\\n");
writeFileSync(join(home, ".cursor", "hooks.json"), '{"version":1}\\n');
// What Claude Code does when a project has a .claude/settings.local.json.
mkdirSync(join(home, ".config", "git"), { recursive: true });
appendFileSync(join(home, ".config", "git", "ignore"), "**/.claude/settings.local.json\\n");
say("changed the agent files; now: " + how);
// The failure in the middle.
if (how === "throw") setTimeout(() => { throw new Error("a scenario failed in the middle"); }, 10);
else if (how === "reject") Promise.reject(new Error("a promise of the run was rejected"));
else if (how === "sigint") { process.kill(process.pid, "SIGINT"); setTimeout(() => {}, 5000); }
else if (how === "exit") process.exit(0);
`;

const CASES = [
  { how: "throw", custom: false, exit: 1 },
  { how: "sigint", custom: true, exit: 130 },
  { how: "reject", custom: false, exit: 1 },
  { how: "exit", custom: true, exit: 0 },
];

for (const c of CASES) {
  test(`the backup restores every file byte for byte after ${c.how}${c.custom ? " (CLAUDE_CONFIG_DIR and CODEX_HOME set)" : ""}`, () => {
    mkdirSync(scratch, { recursive: true });
    const root = mkdtempSync(join(scratch, `${c.how}-`));
    const fake = fakeHome(root, c);
    const workspace = join(root, "lemon-ev-x", "claude", "ws", "expense-tracker");
    const backupDir = join(root, "settings-backup");
    const child = join(root, "child.mjs");
    writeFileSync(child, CHILD);
    const before = snapshot(fake.home);
    // During the run another session starts (a counter, its new project), and the run's own sessions
    // and Connect write the projects of its workspace and of a worktree.
    const json = join(c.custom ? fake.claudeDir : fake.home, ".claude.json");
    const lemon = { type: "stdio", command: join(root, "lemon-ev-x", "bin", "lemon-host") };
    const old = { "/work/expense-tracker": { hasTrustDialogAccepted: true } };
    const others = {
      ...old,
      "/work/other session": { hasTrustDialogAccepted: true, note: '},{"' },
    };
    const during = claudeJson({
      startups: 5,
      projects: {
        ...old,
        [workspace]: { mcpServers: { lemon }, hasTrustDialogAccepted: true },
        "/work/other session": others["/work/other session"],
        [join(root, "lemon-ev-x", "claude", "root", "worktrees", "run-1-a")]: { lastCost: 0.1 },
      },
    });
    for (const file of fake.auth) chmodSync(file, 0o000);
    const run = spawnSync(
      process.execPath,
      [child, fake.home, backupDir, workspace, c.how, join(root, "lemon-ev-x")],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          HOME: fake.home,
          FAKE_AGENT_ENV: JSON.stringify(fake.env),
          AUTH_TEXT,
          CLAUDE_JSON_DURING: during,
        },
        timeout: 30_000,
      },
    );
    for (const file of fake.auth) chmodSync(file, 0o600);
    const output = run.stdout + run.stderr;
    try {
      assert.equal(run.status, c.exit, output);
      assert.match(output, /changed the agent files/);
      // Byte for byte, mode for mode, nothing added and nothing missing.
      const rel = relative(fake.home, json);
      const after = snapshot(fake.home);
      assert.equal(after[rel].split(" ")[1], before[rel].split(" ")[1], "the mode of .claude.json");
      delete after[rel];
      delete before[rel];
      assert.deepEqual(after, before);
      // .claude.json: what the other session wrote stays, the run's two projects are gone, and every
      // other byte is as Claude Code left it.
      assert.equal(readFileSync(json, "utf8"), claudeJson({ startups: 5, projects: others }));
      assert.match(
        output,
        /took out 2 member\(s\) of this run; without the projects of others: 2 members the same; changed: numStartups; projects of this run: 0 before, 0 after/,
      );
      assert.doesNotMatch(output, /other session"|u-1/, "no name of another project, no value");
      // The sha256 printed before and after match, entry by entry, and the run says so.
      const sums = (word) =>
        Object.fromEntries(
          [...output.matchAll(new RegExp(`^${word}\\s+([0-9a-f]{64}|absent)\\s+(.+)$`, "gm"))].map(
            (m) => [m[2].replace(/ DIFFERS.*$/, ""), m[1]],
          ),
        );
      const backedUp = sums("backup");
      const restored = sums("restore");
      assert.ok(Object.keys(backedUp).length >= 14, output);
      assert.match(output, /git\/ignore\n\s+took out the line of this run/);
      assert.ok(!(json in restored), "no equal hash is claimed for .claude.json");
      delete backedUp[json];
      assert.deepEqual(restored, backedUp);
      assert.match(
        output,
        /Every file is as it was before, and \.claude\.json holds nothing of this run\./,
      );
      assert.doesNotMatch(output, /DIFFERS/);
      assert.ok(
        Object.keys(backedUp).some((p) => p.startsWith(fake.claudeDir)),
        "the Claude Code folder is backed up",
      );
      assert.ok(
        Object.keys(backedUp).some((p) => p.startsWith(fake.codexDir)),
        "the Codex folder is backed up",
      );
      // The trust entry of the temporary workspace is gone; the person's own trust entry stays.
      const toml = readFileSync(join(fake.codexDir, "config.toml"), "utf8");
      assert.ok(!toml.includes(workspace));
      assert.ok(toml.includes('[projects."/work/expense-tracker"]'));
      // The auth files: not read (mode 000 while the child ran), not copied, not printed; the
      // account's email is not printed; the copies are gone once every file is back.
      assert.match(output, /backup copies checked: [1-9]\d* files, 0 with auth content/);
      assert.doesNotMatch(output, new RegExp(AUTH_TEXT));
      assert.doesNotMatch(output, /person@example\.invalid/);
      assert.ok(
        !existsSync(backupDir),
        "the backup copies are removed after a restore that worked",
      );
      for (const file of fake.auth) assert.ok(readFileSync(file, "utf8").includes(AUTH_TEXT));
      rmSync(root, { recursive: true, force: true });
    } catch (error) {
      error.message += `\nfake home kept at ${root}`;
      throw error;
    }
  });
}

test("of the git ignore file only the run's own line is taken out", async () => {
  const { agentFiles, backup, restore } = await import(
    pathToFileURL(join(here, "backup.mjs")).href
  );
  mkdirSync(scratch, { recursive: true });
  const line = "**/.claude/settings.local.json\n";
  // Before the run, at its end, after the restore (null: no file).
  const cases = [
    [null, line, null],
    [null, "build/\n" + line, "build/\n"], // the person made the file meanwhile
    ["*.swp\n", "*.swp\n" + line, "*.swp\n"],
    [line + "*.swp\n", line + "*.swp\nout/\n", line + "*.swp\nout/\n"], // the line was there before
    ["*.swp\n", null, null], // the person removed the file meanwhile
    ["*.swp", "*.swp\n" + line, "*.swp\n"],
  ];
  for (const [index, [before, during, after]] of cases.entries()) {
    const root = mkdtempSync(join(scratch, "ignore-"));
    try {
      const home = join(root, "home");
      const file = join(home, ".config", "git", "ignore");
      mkdirSync(join(home, ".config"), { recursive: true });
      if (before !== null) put(file, before);
      const entries = agentFiles({}, home).filter((e) => e.path === file);
      assert.equal(entries.length, 1);
      const manifest = backup(entries, join(root, "copies"), home);
      if (during === null) rmSync(file);
      else put(file, during);
      assert.ok(restore(manifest).ok);
      const now = existsSync(file) ? readFileSync(file, "utf8") : null;
      assert.equal(now, after, `case ${index}`);
      if (before === null && after === null) assert.ok(!existsSync(dirname(file)), "its folder");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("a write of another session between the read and the write of .claude.json is kept", () => {
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, "shared-"));
  try {
    const json = join(root, ".claude.json");
    const run = join(root, "lemon-ev-y");
    const mine = { [join(run, "ws")]: { mcpServers: { lemon: {} } } };
    put(json, claudeJson({ startups: 1, projects: mine }), 0o600);
    let writes = 0;
    const taken = takeOut(json, run, {
      settleMs: 1,
      between: () => {
        writes += 1;
        // The first time another session adds its project just before the write.
        if (writes === 1)
          writeFileSync(json, claudeJson({ startups: 2, projects: { ...mine, "/work/b": {} } }));
      },
    });
    assert.equal(writes, 2, "the first write was given up, the file read again");
    assert.equal(taken, 1);
    assert.equal(
      readFileSync(json, "utf8"),
      claudeJson({ startups: 2, projects: { "/work/b": {} } }),
    );
    assert.equal(lstatSync(json).mode & 0o777, 0o600);
    assert.deepEqual(readdirSync(root), [".claude.json"], "no temporary file is left");
    // A file that is not JSON is never written.
    writeFileSync(json, "{ half");
    assert.throws(() => withoutRun(readFileSync(json, "utf8"), run));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("only the members of the run's folder and its own server are taken out", () => {
  const cut = (text) => withoutRun(text, "/tmp/lemon-ev-z");
  // First, middle, last and only member; a folder whose name only begins the same stays.
  assert.deepEqual(cut('{ "/tmp/lemon-ev-z": 1, "b": [ { "c": "}" } ] }'), {
    text: '{ "b": [ { "c": "}" } ] }',
    taken: 1,
  });
  assert.equal(cut('{"a":1,"/tmp/lemon-ev-z/x":{"y":"\\""},"b":2}').text, '{"a":1,"b":2}');
  assert.equal(cut('{"a":1,\n  "/tmp/lemon-ev-z/x": null\n}').text, '{"a":1\n}');
  assert.equal(cut('{"projects": { "/tmp/lemon-ev-z/x": {} }}').text, '{"projects": {}}');
  assert.equal(cut('{"/tmp/lemon-ev-z2":1}').taken, 0);
  // LEMON's server of the person stays; one that points into the run goes.
  const server = (command) => JSON.stringify({ mcpServers: { lemon: { command } } });
  assert.equal(cut(server("/home/p/.lemon/bin/lemon-host")).taken, 0);
  assert.equal(cut(server("/tmp/lemon-ev-z/root/bin/lemon-host")).text, '{"mcpServers":{}}');
});

test("what Cursor keeps of a run goes, and only that", async () => {
  const { removeCursorTraces } = await import(pathToFileURL(join(here, "backup.mjs")).href);
  mkdirSync(scratch, { recursive: true });
  const home = mkdtempSync(join(scratch, "cursor-"));
  try {
    const put = (rel) => {
      mkdirSync(dirname(join(home, ".cursor", rel)), { recursive: true });
      writeFileSync(join(home, ".cursor", rel), "x");
    };
    const kept = [
      "projects/home-p-app/agent-transcripts/t9/t9.jsonl",
      "projects/var-tmp-lemon-ev-AbC124-three-ws-app/worker.log",
      "projects/var-tmp-lemon-ev-AbC1234-ws/worker.log",
      "chats/other/t9/store.db",
      "chats/both/t8/store.db",
    ];
    const mine = [
      "projects/var-tmp-lemon-ev-AbC123-three-ws-app/agent-transcripts/t1/t1.jsonl",
      "projects/var-tmp-lemon-ev-AbC123-three-ws-app/worker.log",
      "projects/var-tmp-lemon-ev-AbC123-cursor-ws-app/agent-transcripts/t2/t2.jsonl",
      "chats/one/t1/store.db",
      "chats/both/t2/store.db",
    ];
    for (const rel of [...kept, ...mine]) put(rel);
    // A folder that is not a run's own takes nothing away.
    for (const other of ["/var/tmp", "/var/tmp/lemon-ev-", "/home/p", "/"])
      assert.deepEqual(removeCursorTraces(other, home), []);
    assert.equal(removeCursorTraces("/var/tmp/lemon-ev-AbC123", home).length, 4);
    for (const rel of kept) assert.ok(existsSync(join(home, ".cursor", rel)), rel);
    for (const rel of mine) assert.ok(!existsSync(join(home, ".cursor", rel)), rel);
    assert.ok(!existsSync(join(home, ".cursor", "chats", "one")));
    assert.deepEqual(removeCursorTraces("/var/tmp/lemon-ev-AbC123", home), []);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("what Claude Code keeps of a run goes, a cited transcript is copied first, and only that", async () => {
  const { removeClaudeTraces } = await import(pathToFileURL(join(here, "backup.mjs")).href);
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, "claude-"));
  try {
    const put = (rel, text = "x") => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    };
    const kept = [
      "claude/projects/-home-p-app/s9.jsonl",
      "claude/projects/-var-tmp-lemon-ev-AbC124-run-ws-app/s8.jsonl",
      "claude/projects/-var-tmp-lemon-ev-AbC1234-ws/s7.jsonl",
      "claude/history.jsonl",
    ];
    for (const rel of kept) put(rel);
    put("claude/projects/-var-tmp-lemon-ev-AbC123-run-ws-app/s1.jsonl", "one");
    put("claude/projects/-var-tmp-lemon-ev-AbC123-run-ws-app/s2.jsonl", "two");
    put("claude/projects/-var-tmp-lemon-ev-AbC123-run-root-worktrees-a/s3.jsonl", "three");
    put("out/B03/export.json", '{"agentSession":"s1"}');
    put("out/B24/three.md", "Session s3 and s9");
    // A log is no evidence file.
    put("out/.runs/run-1/export.json", "s2");
    const take = (run) =>
      removeClaudeTraces(run, join(root, "claude"), join(root, "out"), join(root, "keep"));
    for (const other of ["/var/tmp", "/var/tmp/lemon-ev-", "/home/p", "/"])
      assert.deepEqual(take(other), { gone: [], kept: [] });
    const done = take("/var/tmp/lemon-ev-AbC123");
    assert.equal(done.gone.length, 2);
    assert.deepEqual(done.kept.sort(), ["s1.jsonl", "s3.jsonl"]);
    assert.deepEqual(readdirSync(join(root, "keep")).sort(), ["s1.jsonl", "s3.jsonl"]);
    assert.equal(readFileSync(join(root, "keep", "s3.jsonl"), "utf8"), "three");
    for (const rel of kept) assert.ok(existsSync(join(root, rel)), rel);
    assert.equal(readdirSync(join(root, "claude", "projects")).length, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the transcripts of one scenario are copied for its logs, and no other's", async () => {
  const { keepClaudeTranscripts } = await import(pathToFileURL(join(here, "backup.mjs")).href);
  mkdirSync(scratch, { recursive: true });
  const root = mkdtempSync(join(scratch, "claude-keep-"));
  try {
    const put = (rel, text) => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    };
    const project = (name) => `claude/projects/-var-tmp-lemon-ev-AbC123-${name}`;
    put(`${project("claude-ws-app")}/s1.jsonl`, "one");
    put(`${project("claude-root-worktrees-a")}/s2.jsonl`, "two");
    put(`${project("claude-ws-app")}/memory/note.md`, "note");
    put(`${project("claude-hooks-ws-app")}/s3.jsonl`, "three");
    const keep = (run, scenario) =>
      keepClaudeTranscripts(run, scenario, join(root, "claude"), join(root, "keep"));
    assert.deepEqual(keep("/var/tmp/lemon-ev-AbC124", "claude"), []);
    assert.deepEqual(keep("/var/tmp", "claude"), []);
    assert.deepEqual(keep("/var/tmp/lemon-ev-AbC123", "claude"), ["s1.jsonl", "s2.jsonl"]);
    assert.deepEqual(readdirSync(join(root, "keep")).sort(), ["s1.jsonl", "s2.jsonl"]);
    assert.equal(readFileSync(join(root, "keep", "s1.jsonl"), "utf8"), "one");
    // They are copied, not moved: the end of the run takes the project folders away.
    assert.ok(existsSync(join(root, project("claude-ws-app"), "s1.jsonl")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("no auth file is in the backup list, and backup refuses one", () => {
  // agentFiles names no auth file, and backup refuses one if a caller adds it.
  return import(pathToFileURL(join(here, "backup.mjs")).href).then(({ agentFiles, backup }) => {
    const names = agentFiles({}, "/home/user").map((e) => e.path);
    for (const auth of ["/home/user/.codex/auth.json", "/home/user/.claude/.credentials.json"])
      assert.ok(!names.includes(auth));
    mkdirSync(scratch, { recursive: true });
    const root = mkdtempSync(join(scratch, "refuse-"));
    try {
      assert.throws(
        () => backup([{ path: join(root, "auth.json"), kind: "file" }], join(root, "b"), root),
        /refusing an auth file/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    assert.ok(!existsSync(join(root, "b")));
  });
});
