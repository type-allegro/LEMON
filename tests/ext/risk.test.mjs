// Integration tests of risk signals through the real binary (docs/extension.md section 16.4: check
// K10): a Claude Code session whose tool calls reach the host through `lemonade-host record`, a real
// host that stores the signals as `risk` events, and journal.since that returns them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  SANDBOX,
  allEvents,
  ensureHost,
  hook,
  makeRepo,
  record,
  removeTree,
  scratch,
  serve,
  waitFor,
} from "./support/index.mjs";

ensureHost();

// On Windows the host only accepts a root inside USERPROFILE, which the support module points at
// a temporary folder: the roots and workspaces of these tests are made there.
process.env.LEMON_TEST_TEMP = SANDBOX.home;

const SESSION = "risk-session-0001";
const risks = (events) => events.filter((e) => e.kind === "risk");
const signalOf = (event) => event.detail.signal;

test("each kind of risk is stored once as a risk event of the session and returned by journal.since", async (t) => {
  const root = scratch("risk-root");
  const outside = scratch("risk-outside");
  const files = {
    "src/a.txt": "alpha\n",
    ".env": "TOKEN=synthetic\n",
    "Cargo.toml": '[package]\nname = "synthetic"\nversion = "1.0.0"\n',
  };
  for (let i = 0; i < 25; i++) files[`gen/f${i}.txt`] = `generated ${i}\n`;
  const fixture = makeRepo(files);
  const { repo } = fixture;
  const host = await serve(root);
  // The host stops first: Windows keeps its files until it has ended.
  t.after(() => host.stop());
  t.after(() => {
    for (const dir of [root, outside, fixture.dir]) removeTree(dir);
  });
  const workspace = await host.client.rpc("journal.open", { root: repo });
  const ws = workspace.id;
  // A tool call as Claude Code reports it: the hook before it runs, what it does to the files, and
  // the hook after it.
  let calls = 0;
  const call = async (tool_name, tool_input, tool_response, run) => {
    const id = `toolu_risk_${++calls}`;
    const report = (name, more) =>
      record(root, hook(SESSION, name, repo, { tool_name, tool_input, tool_use_id: id, ...more }));
    await report("PreToolUse", {});
    run();
    await report("PostToolUse", { tool_response });
  };
  const bash = (command, run = () => {}) =>
    call("Bash", { command }, { stdout: "", stderr: "", interrupted: false }, run);
  const tool = (name, input, run = () => {}) => call(name, input, { success: true }, run);

  await record(root, hook(SESSION, "SessionStart", repo, { source: "startup" }));
  await record(root, hook(SESSION, "UserPromptSubmit", repo, { prompt: "Tidy the project" }));
  // A harmless command raises nothing.
  await bash("ls -la src");
  // network
  await bash("curl -s https://example.invalid/data.json");
  // outside-write
  const elsewhere = join(outside, "notes.txt");
  await tool("Write", { file_path: elsewhere, content: "synthetic\n" });
  // secret
  await tool("Read", { file_path: join(repo, ".env") });
  // force
  await bash("git push --force origin main");
  // dependencies: a package manager before it runs (beside its network call), and an agent's
  // edit of a manifest.
  await bash("npm install date-fns@4");
  const manifest = join(repo, "Cargo.toml");
  await tool(
    "Edit",
    {
      file_path: manifest,
      old_string: 'version = "1.0.0"',
      new_string: 'version = "1.0.1"',
    },
    () => writeFileSync(manifest, '[package]\nname = "synthetic"\nversion = "1.0.1"\n'),
  );
  // mass-delete: found by the scan, 25 files, one danger signal for the turn.
  const remove = "rm gen/f0.txt gen/f1.txt gen/f2.txt";
  await bash(remove, () => {
    for (let i = 0; i < 25; i++) unlinkSync(join(repo, `gen/f${i}.txt`));
  });

  const events = await waitFor(
    async () => {
      const all = await allEvents(host.client, ws);
      const kinds = new Set(risks(all).map((e) => signalOf(e).kind));
      return ["network", "outside-write", "secret", "force", "mass-delete", "dependencies"].every(
        (k) => kinds.has(k),
      ) && risks(all).filter((e) => signalOf(e).kind === "dependencies").length >= 2
        ? all
        : null;
    },
    { label: "a risk event of every kind", timeout: 20_000 },
  );
  const found = risks(events);
  const ofKind = (kind) => found.filter((e) => signalOf(e).kind === kind);
  for (const kind of ["outside-write", "secret", "mass-delete"]) {
    assert.equal(ofKind(kind).length, 1, kind);
  }
  // A force push is a network call and a force too (section 16.1): two signals for one call.
  const curls = ofKind("network").filter((e) => /^curl /.test(signalOf(e).command ?? ""));
  assert.equal(curls.length, 1);
  // So is npm install a network call that changes package.json and package-lock.json: two
  // signals for one call, each stored once.
  assert.equal(ofKind("network").length, 3);
  assert.equal(ofKind("force").length, 1);
  const deps = ofKind("dependencies").map(signalOf);
  assert.deepEqual(
    deps.map((s) => [s.text.code, s.text.text, s.severity]),
    [
      ["risk.dependencies.two", "Changes package.json and package-lock.json", "warn"],
      ["risk.dependencies.one", "Changes Cargo.toml", "warn"],
    ],
  );
  assert.equal(deps[0].command, "npm install date-fns@4");
  assert.deepEqual(deps[0].text.args, { file: "package.json", other: "package-lock.json" });
  const npm = found.filter((e) => signalOf(e).command === "npm install date-fns@4");
  assert.deepEqual(npm.map((e) => signalOf(e).kind).sort(), ["dependencies", "network"]);
  assert.equal(npm[0].detail.signal.event, npm[1].detail.signal.event);
  // A harmless command raises nothing, and the mass delete names the command that deleted: a scan
  // of an earlier command that ran meanwhile takes nothing of it.
  assert.deepEqual(
    found.filter((e) => /^ls /.test(signalOf(e).command ?? "")),
    [],
  );
  assert.equal(signalOf(ofKind("mass-delete")[0]).command, remove);

  const episodes = (await host.client.rpc("journal.episodes", { workspace: ws, limit: 10 }))
    .episodes;
  assert.equal(episodes.length, 1);
  for (const e of found) {
    const signal = signalOf(e);
    assert.equal(e.actor, "claude-code");
    assert.deepEqual([e.session, e.episode], [episodes[0].session, episodes[0].id]);
    // The title of an event has 140 letters at most; the signal has the whole text.
    const { text } = signal.text;
    assert.equal(e.summary, text.length > 140 ? text.slice(0, 139) + "…" : text);
    assert.equal(e.summaryCode?.code ?? e.summary_code?.code, signal.text.code);
    assert.match(signal.id, /^r-[0-9a-f]{16}$/);
    assert.ok(["warn", "danger"].includes(signal.severity));
  }
  const massDelete = signalOf(ofKind("mass-delete")[0]);
  assert.equal(massDelete.severity, "danger");
  const commands = events.filter((e) => e.kind === "command");
  assert.ok(commands.some((c) => c.id === massDelete.event));
  assert.equal(massDelete.text.code, "risk.massDelete");
  assert.deepEqual(massDelete.text.args, { count: 25 });
  assert.equal(
    signalOf(ofKind("outside-write")[0]).path.replaceAll("\\", "/").endsWith("notes.txt"),
    true,
  );
  assert.equal(signalOf(ofKind("secret")[0]).text.code, "risk.secret.read");
  assert.equal(signalOf(curls[0]).text.code, "risk.network.url");
  assert.deepEqual(signalOf(curls[0]).text.args, { host: "example.invalid" });
  assert.equal(signalOf(curls[0]).severity, "warn");
  assert.equal(signalOf(ofKind("force")[0]).text.code, "risk.force.push");

  // The session record counts the signals, and journal.since returns them after a seq.
  const since = await host.client.rpc("journal.since", { workspace: ws, after: 0, limit: 1000 });
  assert.equal(since.sessions.length, 1);
  assert.equal(since.sessions[0].risk, found.length);
  // Section 16.3: however few events a read of the session asks for, it has every signal of it, and
  // each record of the session has their counts.
  const {
    session,
    events: page,
    signals,
  } = await host.client.rpc("journal.session", {
    workspace: ws,
    id: since.sessions[0].id,
    limit: 2,
  });
  assert.equal(page.length, 2);
  const ids = (list) => list.map(({ id }) => id).sort();
  assert.deepEqual(ids(signals), ids(found.map(signalOf)));
  assert.deepEqual(
    session.risks.map(({ kind, severity, count }) => [kind, severity, count]),
    ["outside-write", "mass-delete", "network", "secret", "force", "dependencies"].map((kind) => {
      const raised = ofKind(kind).map(signalOf);
      return [kind, raised[0].severity, raised.length];
    }),
  );
  const listed = await host.client.rpc("journal.sessions", { workspace: ws, limit: 500 });
  assert.deepEqual(listed.sessions[0].risks, session.risks);
  assert.deepEqual(since.sessions[0].risks, session.risks);
  const lastSeq = Math.max(...found.map((e) => e.seq));
  const later = await host.client.rpc("journal.since", {
    workspace: ws,
    after: lastSeq - 1,
    limit: 1000,
  });
  assert.ok(risks(later.events).some((e) => e.seq === lastSeq));

  // Another curl is another call and a new signal; a harmless command adds none.
  await bash("curl -s https://example.invalid/data.json");
  await bash("ls");
  await waitFor(async () => (await host.client.rpc("journal.status", {})).spoolPending === 0, {
    label: "the spool to drain",
  });
  const again = risks(await allEvents(host.client, ws));
  assert.equal(again.length, found.length + 1);
  assert.equal(again.filter((e) => /^curl /.test(signalOf(e).command ?? "")).length, 2);
});

test("a command no rule knows that changed a named path outside is a signal, and one that did not is none (K14)", async (t) => {
  const root = scratch("risk-seen-root");
  const outside = scratch("risk-seen-outside");
  const fixture = makeRepo({ "a.txt": "alpha\n" });
  const { repo } = fixture;
  writeFileSync(join(outside, "kept.txt"), "before\n");
  writeFileSync(join(outside, "changed.txt"), "before\n");
  const host = await serve(root);
  t.after(() => host.stop());
  t.after(() => {
    for (const dir of [root, outside, fixture.dir]) removeTree(dir);
  });
  const ws = (await host.client.rpc("journal.open", { root: repo })).id;
  const drained = () =>
    waitFor(async () => (await host.client.rpc("journal.status", {})).spoolPending === 0, {
      label: "the spool to drain",
    });
  let calls = 0;
  const bash = async (command, run) => {
    const call = {
      tool_name: "Bash",
      tool_input: { command },
      tool_use_id: `toolu_seen_${++calls}`,
    };
    await record(root, hook(SESSION, "PreToolUse", repo, call));
    await drained();
    run();
    const tool_response = { stdout: "", stderr: "", interrupted: false };
    await record(root, hook(SESSION, "PostToolUse", repo, { ...call, tool_response }));
    await drained();
  };
  const at = (name) => join(outside, name).replaceAll("\\", "/");
  await record(root, hook(SESSION, "UserPromptSubmit", repo, { prompt: "Build" }));
  await bash(`./build.sh ${at("kept.txt")}`, () => {});
  const started = Date.now();
  await bash(`./build.sh ${at("changed.txt")}`, () =>
    writeFileSync(join(outside, "changed.txt"), "after\n"),
  );
  const signals = risks(await allEvents(host.client, ws)).map(signalOf);
  assert.equal(signals.length, 1, JSON.stringify(signals));
  const [seen] = signals;
  assert.equal(seen.kind, "outside-write");
  assert.equal(seen.text.code, "risk.outsideWrite.changed");
  assert.ok(seen.path.replaceAll("\\", "/").endsWith("/changed.txt"), seen.path);
  // The time is the file's: a file system can round it down to its own step.
  assert.ok(seen.at >= started - 2000 && seen.at <= Date.now(), `${seen.at} after ${started}`);
  assert.equal(seen.text.args.time, seen.at);
});

test("deleting binary files, empty files or more files than a scan stores raises a mass delete", async (t) => {
  const root = scratch("risk-mass-root");
  const cases = [
    ["binary", 25, (i) => Buffer.from([0, 159, 146, 150, i])],
    ["empty", 25, () => ""],
    ["text", 700, (i) => `line ${i}\n`],
  ].map(([name, count, content]) => {
    const fixture = makeRepo({ "keep.txt": "keep\n" });
    mkdirSync(join(fixture.repo, "many"));
    for (let i = 0; i < count; i++) writeFileSync(join(fixture.repo, `many/f${i}`), content(i));
    const git = (...args) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
        cwd: fixture.repo,
        stdio: "pipe",
      });
    git("add", "-A");
    git("commit", "-q", "-m", "many");
    return { name, count, ...fixture };
  });
  const host = await serve(root);
  t.after(() => host.stop());
  t.after(() => {
    for (const dir of [root, ...cases.map((c) => c.dir)]) removeTree(dir);
  });
  for (const { name, count, repo } of cases) {
    const ws = (await host.client.rpc("journal.open", { root: repo })).id;
    const session = `risk-mass-${name}`;
    const bash = async (phase, command) =>
      record(
        root,
        hook(session, phase === "pre" ? "PreToolUse" : "PostToolUse", repo, {
          tool_name: "Bash",
          tool_use_id: `toolu_${name}_${command.length}`,
          tool_input: { command },
          tool_response: { stdout: "", stderr: "", interrupted: false },
        }),
        { phase },
      );
    await record(root, hook(session, "SessionStart", repo, { source: "startup" }));
    await record(root, hook(session, "UserPromptSubmit", repo, { prompt: "Remove them" }));
    await bash("pre", "node clean.js");
    rmSync(join(repo, "many"), { recursive: true });
    await bash("post", "node clean.js");
    const found = await waitFor(
      async () => {
        const all = risks(await allEvents(host.client, ws));
        return all.length > 0 ? all : null;
      },
      { label: `the mass delete of ${count} ${name} files`, timeout: 20_000 },
    );
    assert.deepEqual(
      found.map((e) => [signalOf(e).kind, signalOf(e).severity, e.summary]),
      [["mass-delete", "danger", `Deletes ${count} files`]],
      name,
    );
  }
});
