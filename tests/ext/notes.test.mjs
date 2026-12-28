// Assumptions agents record (docs/extension.md section 5.9), through the real binary and a real
// host: `lemonade-host note` itself, then Claude Code, Codex and Cursor sessions whose command runs
// it, read back through journal.decisions and printed to the next session start.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  binary,
  cleanup,
  ensureHost,
  hook,
  makeRepo,
  record,
  scratch,
  serve,
  waitFor,
} from "./support/index.mjs";

ensureHost();

const OPEN = "Open assumptions, not confirmed by a person:";
const bin = () => realpathSync(binary).replaceAll("\\", "/");

function note(args) {
  const out = spawnSync(binary, ["note", ...args], {
    encoding: "utf8",
    env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
  });
  return { code: out.status, stdout: out.stdout, stderr: out.stderr };
}

test("lemonade-host note checks its arguments, prints and exits 0, or prints a usage and exits 2", () => {
  const good = note([
    "--key",
    "page size",
    "--value",
    "50 rows",
    "--why",
    "unknown",
    "--paths",
    "a,b",
  ]);
  assert.deepEqual(good, { code: 0, stdout: "Noted for LEMON: page size = 50 rows\n", stderr: "" });
  for (const args of [
    [],
    ["--key", "k"],
    ["--value", "v"],
    ["--key", "", "--value", "v"],
    [
      "--key",
      "k",
      "--value",
      "v",
      "--paths",
      Array.from({ length: 21 }, (_, i) => `p${i}`).join(","),
    ],
    ["--key", "k".repeat(201), "--value", "v"],
    ["--key", "k", "--value", "v".repeat(2001)],
    ["--key", "k", "--value", "v", "--why", "w".repeat(4001)],
    ["--key", "k", "--value", "v", "--nope", "x"],
    ["stray"],
  ]) {
    const bad = note(args);
    assert.equal(bad.code, 2, JSON.stringify(args).slice(0, 80));
    assert.equal(bad.stdout, "");
    assert.match(bad.stderr, /^Usage: lemonade-host note --key .*\n$/);
    assert.equal(bad.stderr.trim().split("\n").length, 1);
  }
  const limits = note([
    "--key",
    "k".repeat(200),
    "--value",
    "v".repeat(2000),
    "--why",
    "w".repeat(4000),
    "--paths",
    Array.from({ length: 20 }, (_, i) => `p${i}`).join(","),
  ]);
  assert.equal(limits.code, 0);
});

test("a note run by a Claude Code, Codex or Cursor session becomes an assumption of that episode", async (t) => {
  const root = scratch("notes-root");
  const fixture = makeRepo();
  const { repo } = fixture;
  const clean = cleanup(t);
  clean.dir(root);
  clean.dir(fixture.dir);
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);
  const workspace = await rpc("journal.open", { root: repo });
  const ws = workspace.id;
  const drained = () =>
    waitFor(async () => (await rpc("journal.status", {})).spoolPending === 0, {
      label: "the spool to drain",
    });

  const claude = "claude-session-0001";
  const codex = "codex-session-0001";
  const cursor = "cursor-conversation-0001";
  const posix = `"${bin()}" note --key "page size" --value "50 rows" --why "the API default is unknown" --paths src/list.ts,src/api.ts`;
  const shell = (command) => ({ tool_name: "Bash", tool_input: { command } });

  // Claude Code: a `cd` and environment prefix, the quoted binary, an `&&` after it.
  await record(root, hook(claude, "SessionStart", repo, { source: "startup" }));
  await record(root, hook(claude, "UserPromptSubmit", repo, { prompt: "Add paging" }));
  await record(
    root,
    hook(claude, "PostToolUse", repo, {
      ...shell(`cd "${repo}" && LEMON_X=1 ${posix} && echo done`),
      tool_response: {
        stdout: "Noted for LEMON: page size = 50 rows\n",
        stderr: "",
        interrupted: false,
      },
    }),
  );
  // Codex: no quoting trouble in the value, exit code in the response.
  await record(root, hook(codex, "SessionStart", repo, { source: "startup" }), { source: "codex" });
  await record(
    root,
    hook(codex, "PostToolUse", repo, {
      ...shell(`'${bin()}' note --key retries --value 3 --why 'no limit given'`),
      tool_response: { exit_code: 0, output: "Noted for LEMON: retries = 3" },
    }),
    { source: "codex" },
  );
  // Cursor, native hooks: PowerShell's call operator.
  await record(
    root,
    { session_id: cursor, hook_event_name: "sessionStart", cwd: repo },
    { source: "cursor" },
  );
  await record(
    root,
    {
      conversation_id: cursor,
      hook_event_name: "postToolUse",
      cwd: repo,
      tool_name: "Shell",
      tool_input: {
        command: `& "${bin()}" note --key "cache" --value "none" --why "nothing says" `,
      },
      tool_output: JSON.stringify({ exitCode: 0, stdout: "Noted for LEMON: cache = none" }),
    },
    { source: "cursor" },
  );
  await drained();

  const { decisions } = await rpc("journal.decisions", { workspace: ws });
  assert.equal(decisions.length, 3);
  // Section 22.2: a decision names its session and its episode. Only Claude Code got an
  // instruction, so only its note belongs to an episode.
  const { sessions } = await rpc("journal.sessions", { workspace: ws, limit: 10 });
  const sessionOf = (agent) => sessions.find((s) => s.agentSession === agent);
  const { episodes } = await rpc("journal.episodes", { workspace: ws, limit: 10 });
  const episodeOf = (agent) => episodes.find((e) => e.session === sessionOf(agent)?.id) ?? null;
  assert.deepEqual(
    episodes.map((e) => e.session),
    [sessionOf(claude).id],
  );
  const events = (await rpc("journal.since", { workspace: ws, after: 0, limit: 1000 })).events;
  const byKey = Object.fromEntries(decisions.map((d) => [d.key, d]));
  const expected = [
    ["page size", "50 rows", "claude-code", claude, "the API default is unknown"],
    ["retries", "3", "codex", codex, "no limit given"],
    ["cache", "none", "cursor", cursor, "nothing says"],
  ];
  for (const [key, value, actor, session, why] of expected) {
    const d = byKey[key];
    assert.ok(d, key);
    assert.equal(d.status, "assumption");
    assert.equal(d.value, value);
    assert.equal(d.actor, actor);
    assert.equal(d.session, sessionOf(session).id, `${actor} session`);
    assert.equal(d.episode, episodeOf(session)?.id ?? null, `${actor} episode`);
    assert.equal(sessionOf(session).actor, actor);
    assert.equal(d.rationale, why);
    const command = events.find((e) => e.id === d.event);
    assert.equal(command.kind, "command");
    assert.equal(
      command.summary,
      actor === "claude-code"
        ? "Ran echo done · noted page size"
        : `Noted assumption: ${key} = ${value}`,
    );
    assert.deepEqual([command.session, command.episode], [d.session, d.episode]);
    const created = events.find((e) => e.kind === "decision" && e.detail.decision === d.id);
    assert.deepEqual(
      [created.actor, created.session, created.episode, created.detail.action],
      [actor, d.session, d.episode, "created"],
    );
  }
  assert.deepEqual(byKey["page size"].paths, ["src/list.ts", "src/api.ts"]);

  // Noting the same key and value again, a failed command and invalid arguments create nothing.
  await record(
    root,
    hook(claude, "PostToolUse", repo, {
      ...shell(posix),
      tool_response: { stdout: "", stderr: "", interrupted: false },
    }),
  );
  await record(
    root,
    hook(claude, "PostToolUseFailure", repo, {
      ...shell(`"${bin()}" note --key other --value x`),
      error: "Exit code 1\nfailed",
    }),
  );
  await record(
    root,
    hook(claude, "PostToolUse", repo, {
      ...shell(`"${bin()}" note --key only-a-key`),
      tool_response: { stdout: "", stderr: "", interrupted: false },
    }),
  );
  await drained();
  assert.equal((await rpc("journal.decisions", { workspace: ws })).decisions.length, 3);

  // A new session of any tool starts with the open assumptions, newest first, with its shell's
  // form of the instruction. Each one names the number its session took when it started, the
  // number of its first episode (section 3.1): Claude Code's episode is #1, and the sessions of
  // Codex and Cursor, started next and without an instruction yet, hold #2 and #3.
  assert.equal(episodeOf(claude).number, 1);
  const lines = [
    `- cache: none (Cursor #3)`,
    `- retries: 3 (Codex #2)`,
    `- page size: 50 rows (Claude Code #${episodeOf(claude).number})`,
  ];
  for (const [source, name] of [
    ["claude-code", "SessionStart"],
    ["codex", "SessionStart"],
    ["cursor", "sessionStart"],
  ]) {
    const out = await record(root, hook(`next-${source}`, name, repo, {}), { source });
    const json = JSON.parse(out.stdout);
    const text =
      source === "cursor" ? json.additional_context : json.hookSpecificOutput.additionalContext;
    const rows = text.split("\n");
    const at = rows.indexOf(OPEN);
    assert.ok(at > 0, `${source}: ${text}`);
    assert.deepEqual(rows.slice(at + 1, at + 4), lines, source);
    assert.match(rows.at(-1), /^When you assume something the user did not say .* note --key /);
    assert.ok(rows.at(-1).includes(`"${bin()}" note --key "<short name>"`), source);
  }
});

test("a note chained after another command counts when its line is in the output", async (t) => {
  const root = scratch("notes-chained");
  const fixture = makeRepo();
  const { repo } = fixture;
  const clean = cleanup(t);
  clean.dir(root);
  clean.dir(fixture.dir);
  const host = clean.host(await serve(root));
  const rpc = (method, params) => host.client.rpc(method, params);
  const workspace = await rpc("journal.open", { root: repo });
  const drained = () =>
    waitFor(async () => (await rpc("journal.status", {})).spoolPending === 0, {
      label: "the spool to drain",
    });

  // The command recorded from cursor-agent 2026.12.15: printf … > src/kelvin.js && "<bin>" note …
  const recorded = JSON.parse(
    readFileSync(
      join(
        fileURLToPath(new URL("../../host/tests/journal/fixtures/", import.meta.url)),
        "cursor-agent-2026.12.15-hooks.jsonl",
      ),
      "utf8",
    ).split("\n")[2],
  );
  const command = recorded.tool_input.command
    .replaceAll("/work/units", repo.replaceAll("\\", "/"))
    .replaceAll("/work/scratch/cursor-real/root/bin/lemonade-host", bin());
  assert.ok(command.startsWith("printf ") && command.includes(" && "));
  await record(
    root,
    {
      ...recorded,
      tool_input: { ...recorded.tool_input, command },
      workspace_roots: [repo],
      transcript_path: null,
    },
    { source: "cursor" },
  );
  // The same note after a step whose output has no line (it did not run) creates nothing.
  const quiet = `false && "${bin()}" note --key "never ran" --value "x"`;
  await record(
    root,
    {
      ...recorded,
      tool_input: { command: quiet },
      tool_output: JSON.stringify({ output: "", exitCode: 0 }),
      workspace_roots: [repo],
      transcript_path: null,
    },
    { source: "cursor" },
  );
  await drained();

  const { decisions } = await rpc("journal.decisions", { workspace: workspace.id });
  assert.equal(decisions.length, 1);
  const [d] = decisions;
  assert.deepEqual(
    [d.key, d.value, d.status, d.actor, d.rationale],
    [
      "below-absolute-zero",
      "clamp toKelvin to 0 K",
      "assumption",
      "cursor",
      "no spec; unphysical negative K avoided",
    ],
  );
  // The conversation sent no prompt: the note belongs to its session and to no episode.
  const { sessions } = await rpc("journal.sessions", { workspace: workspace.id, limit: 10 });
  assert.equal(sessions.length, 1);
  assert.deepEqual([d.session, d.episode], [sessions[0].id, null]);
  assert.equal(sessions[0].actor, "cursor");
  assert.deepEqual(
    (await rpc("journal.episodes", { workspace: workspace.id, limit: 10 })).episodes,
    [],
  );
  const events = (await rpc("journal.since", { workspace: workspace.id, after: 0, limit: 1000 }))
    .events;
  const ran = events.find((e) => e.id === d.event);
  assert.equal(ran.kind, "command");
  // Rules 2 and 5 of section 4.12: the redirection writes a file, then notes an assumption.
  const summary = `Wrote ${repo.replaceAll("\\", "/")}/src/kelvin.js · noted below-absolute-zero`;
  const chars = [...summary];
  assert.equal(ran.summary, chars.length > 140 ? chars.slice(0, 139).join("") + "…" : summary);
  const created = events.find((e) => e.kind === "decision");
  assert.deepEqual(
    [created.actor, created.episode, created.detail.action],
    ["cursor", d.episode, "created"],
  );
  assert.ok(created.seq > ran.seq);
  assert.equal(events.filter((e) => e.kind === "command").length, 2);
});
