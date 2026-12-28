// The built SDK against the real host (docs/extension.md section 21.4, O8): `watch` and `log`
// through `lemonade-host client`, in both module formats. Synthetic data only; no model, no network.
//   node --test --test-concurrency=1 sdk/test/real.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  SANDBOX,
  binary,
  cleanup,
  ensureHost,
  makeRepo,
  serve,
} from "../../tests/ext/support/index.mjs";

ensureHost();
const repoRoot = resolve(import.meta.dirname, "..", "..");
// A build that is up to date is quick; a test never runs against a stale `dist`.
execFileSync(process.execPath, [join(repoRoot, "scripts", "package-sdk.mjs"), "--build"], {
  cwd: repoRoot,
  stdio: "inherit",
});
const esm = await import(pathToFileURL(join(repoRoot, "sdk", "dist", "esm", "index.js")).href);
const cjs = createRequire(import.meta.url)(join(repoRoot, "sdk", "dist", "cjs", "index.js"));

/** The host accepts a root only inside the user profile on Windows, which the support module points at the sandbox. */
const folder = (label) => mkdtempSync(join(SANDBOX.home, `${label}-`));
const env = { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" };

async function rig(t, { serveHost = true } = {}) {
  const clean = cleanup(t);
  const dir = clean.dir(folder("sdk"));
  const fixture = makeRepo();
  clean.dir(fixture.dir);
  const root = join(dir, "root");
  const host = serveHost ? clean.host(await serve(root)) : null;
  return { root, repo: fixture.repo, host, clean };
}

for (const [name, sdk] of [
  ["ESM", esm],
  ["CommonJS", cjs],
]) {
  test(`O8 (${name}): the events that log recorded come back from watch`, async (t) => {
    const { root, repo } = await rig(t);
    const lemon = await sdk.LemonClient.connect({ root, binary, env });
    t.after(() => lemon.close());
    assert.equal((await lemon.status()).schema, 3);

    const batches = [];
    const watching = (async () => {
      let events = 0;
      for await (const batch of lemon.watch({ workspace: repo, after: 0 })) {
        batches.push(batch);
        events += batch.events.length;
        if (events >= 3) return;
      }
    })();

    // The workspace is known to the host once the SDK has opened it.
    await lemon.sessions({ workspace: repo });
    const first = await lemon.log({
      workspace: repo,
      tool: "my-agent",
      session: "s1",
      events: [
        { kind: "prompt", summary: "Add a kelvin helper" },
        { kind: "message", summary: "Reading the file" },
      ],
    });
    assert.equal(first.stored, 2);
    // The same change twice stores once.
    const again = await lemon.log({
      workspace: repo,
      tool: "my-agent",
      session: "s1",
      events: [
        { kind: "command", summary: "ran the tests", detail: { command: "npm test", exitCode: 0 } },
      ],
      change: "same-change",
    });
    const repeat = await lemon.log({
      workspace: repo,
      tool: "my-agent",
      session: "s1",
      events: [
        { kind: "command", summary: "ran the tests", detail: { command: "npm test", exitCode: 0 } },
      ],
      change: "same-change",
    });
    assert.deepEqual(repeat, again);
    await watching;

    const events = batches.flatMap((batch) => batch.events);
    assert.deepEqual(
      events.map((e) => [e.kind, e.summary]),
      [
        ["prompt", "Prompt: Add a kelvin helper"],
        ["message", "Reading the file"],
        ["command", "ran the tests"],
      ],
    );
    assert.ok(events.every((e, i) => i === 0 || e.seq > events[i - 1].seq));
    assert.ok(events.every((e) => e.actor === "other"));
    assert.equal(first.session, again.session);

    const sessions = await lemon.sessions({ workspace: repo });
    assert.equal(sessions.sessions.length, 1);
    assert.equal(sessions.sessions[0].id, first.session);
    assert.deepEqual((await lemon.decisions({ workspace: repo })).decisions, []);
    const since = await lemon.call("journal.since", {
      workspace: sessions.sessions[0].workspace,
      after: 0,
      limit: 100,
    });
    assert.equal(since.events.length, 3);
    // A refusal of the host is a LemonError with the host's kind.
    await assert.rejects(
      lemon.log({ workspace: repo, tool: "my-agent", session: "s1", events: [] }),
      (error) => error instanceof sdk.LemonError && error.code === "invalid",
    );
    // B27: a detail key the host does not read is no lost result: the caller hears which it reads.
    await assert.rejects(
      lemon.log({
        workspace: repo,
        tool: "my-agent",
        session: "s1",
        events: [{ kind: "command", summary: "npm test", detail: { exit_code: 1 } }],
      }),
      {
        name: "LemonError",
        code: "invalid",
        message:
          'LEMON does not read "exit_code" in the detail of a command event. It reads: command, exitCode, failed, output, durationMs.',
      },
    );
    // One without a result is no pass, and `checkResult` says so.
    await lemon.log({
      workspace: repo,
      tool: "my-agent",
      session: "s2",
      events: [{ kind: "command", summary: "npm test" }],
    });
    const untold = (await lemon.sessions({ workspace: repo })).sessions.find(
      (session) => session.agentSession === "s2",
    );
    assert.deepEqual(untold.verification, { state: "none", checks: [] });
    const last = await lemon.call("journal.since", {
      workspace: untold.workspace,
      after: since.last,
      limit: 100,
    });
    assert.equal(sdk.checkResult(last.events[0].detail), "untold");
  });
}

test("O8: connect starts the host when none runs, and the CLI-free flow works end to end", async (t) => {
  const { root, repo, clean } = await rig(t, { serveHost: false });
  const lemon = await esm.LemonClient.connect({ root, binary, env });
  // The host this client started outlives it: it is stopped by name, then the client closes.
  clean.host({
    stop: async () => {
      await lemon.call("shutdown", {}).catch(() => undefined);
      lemon.close();
      await new Promise((done) => setTimeout(done, 500));
    },
  });
  assert.equal((await lemon.status()).schema, 3);
  const logged = await lemon.log({
    workspace: repo,
    tool: "my-agent",
    session: "s9",
    events: [{ kind: "note", summary: "", detail: { key: "port", value: "8080" } }],
  });
  assert.equal(logged.stored, 1);
  const answer = await lemon.why({ workspace: repo, path: "src/a.txt", line: 1 });
  assert.equal(typeof answer.known, "boolean");
  assert.equal((await lemon.decisions({ workspace: repo })).decisions[0].key, "port");
});

test("O8: a host that ends at its start says why, and connect passes it on", async (t) => {
  const { root } = await rig(t, { serveHost: false });
  // A file where the host keeps its keys: `client` finds no host, and `serve` cannot run.
  mkdirSync(root, { mode: 0o700 });
  writeFileSync(join(root, "identity"), "x");
  const begun = Date.now();
  await assert.rejects(esm.LemonClient.connect({ root, binary, env }), (error) => {
    assert.equal(error.code, "nohost");
    const begins = `No LEMON host could be started in ${root}: `;
    assert.ok(error.message.startsWith(begins), error.message);
    assert.ok(error.message.length > begins.length + 5, error.message);
    return true;
  });
  assert.ok(Date.now() - begun < 15_000, "it does not wait for a host that has ended");
});
