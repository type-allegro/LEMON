// A disk that takes nothing more (docs/desktop.md section 16.1), with the real host. It may write files of
// a few megabytes only, which is a full disk to it, until it may write as much as it wants again: the
// window says so with a sentence of the host, nothing is stored half, and the work goes on by itself.
// Or its folder becomes read-only: what it can still store it does, and what it cannot is said.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CLAUDE, CODEX, claude, codex, projectOf, world } from "./play.mjs";
import {
  Client,
  ask,
  attachWindow,
  binary,
  calledNow,
  cleanup,
  ensureHost,
  makeRepo,
  scratch,
  waitFor,
} from "./support.mjs";
import { ends, hostOf, mayWrite, only } from "./system.mjs";

ensureHost();

/** A host whose files end at `kib`. The signal of the limit is ignored: a write fails as it does on a full disk. */
async function limitedHost(t, clean, root, kib) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const script = `trap "" XFSZ; ulimit -S -f ${kib}; exec "$0" serve --root "$1" --window on`;
  const child = spawn("bash", ["-c", script, binary, root], { stdio: "ignore" });
  clean.host({
    async stop() {
      child.kill("SIGKILL");
      await waitFor(() => child.exitCode !== null || child.signalCode !== null);
    },
  });
  await waitFor(() => ask(root, "hello"), { label: "the host" });
  const client = new Client(root);
  t.after(() => client.close());
  const room = () =>
    execFileSync("prlimit", ["--pid", String(child.pid), "--fsize=unlimited:unlimited"]);
  return { client, room };
}

test(
  "a full disk is said, stores nothing half, and is over once there is room",
  only.linux("prlimit is a program of Linux"),
  async (t) => {
    const clean = cleanup(t);
    const { dir, repo } = makeRepo();
    clean.dir(dir);
    const root = join(clean.dir(scratch("full")), "data");
    const { client, room } = await limitedHost(t, clean, root, 2048);
    await attachWindow(t, root);
    const about = { agent: "claude-code", conversation: "full-0001" };
    const { project } = await client.rpc("call.open", {
      call: calledNow(root, about.conversation, repo),
    });
    const set = (n) =>
      client.rpc("plan.set", {
        ...about,
        plan: {
          title: `Plan ${n}`,
          replace: "again",
          features: [
            {
              name: "Lists",
              steps: Array.from({ length: 60 }, (_, i) => ({
                id: `s${i}`,
                name: `Step ${n} ${i} ${"x".repeat(20)}`,
                size: 1,
              })),
            },
          ],
        },
        change: `plan-${n}`,
      });
    const { seq: start, records } = await client.rpc("app.state", { project: project.id });
    assert.equal(records, null);

    let stored = 0;
    let refused = null;
    while (refused === null && stored < 400)
      await set(stored + 1).then(
        () => (stored += 1),
        (error) => (refused = error),
      );
    assert.ok(stored > 0 && refused, `${stored} plans were stored`);
    assert.equal(refused.message, "The disk is full. LEMON cannot keep what happens now.");

    // The waiting window hears of it, although no row can say it.
    const { seq } = await client.rpc("journal.wait", { after: start, timeoutMs: 5000 });
    const full = await client.rpc("app.state", { project: project.id, after: start });
    assert.equal(full.records.code, "records.full");
    assert.equal(
      full.plan.title,
      `Plan ${stored}`,
      "the plan is the last one that was stored whole",
    );
    assert.equal(full.plan.steps.length, 60);
    const waiting = client.rpc("journal.wait", { after: seq, timeoutMs: 15_000 });

    room();
    const over = await waiting;
    assert.ok(over.seq > seq, "the window hears that there is room");
    const again = await client.rpc("app.state", { project: project.id, after: seq });
    assert.equal(again.records, null);
    // The refused plan is sent again with its change, and is stored once.
    await set(stored + 1);
    await set(stored + 1);
    const after = await client.rpc("app.state", { project: project.id });
    assert.equal(after.plan.title, `Plan ${stored + 1}`);
    assert.equal(after.plan.number, full.plan.number + 1);
  },
);

test("a data folder that becomes read-only while LEMON works loses nothing", async (t) => {
  const at = await world(cleanup(t));
  const [one, two] = [claude(at, CLAUDE), codex(at, CODEX)];
  await one.starts("startup");
  await one.calls("Read dates");
  at.project = await projectOf(at);
  await at.window.ask("shows", { project: at.project });
  await two.begins();

  const folders = readdirSync(at.root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name));
  const become = (isWritable) => mayWrite([at.root, ...folders], isWritable);
  const said = async (text) => {
    const { events } = await at.call("app.events", { project: at.project, limit: 500 });
    return events.filter((event) => JSON.stringify(event).includes(text)).length;
  };
  const isSaid = (text) => waitFor(async () => (await said(text)) === 1, { label: text });
  become(false);
  try {
    // The host has its store open and goes on.
    await one.says("The dates have slashes.");
    await isSaid("The dates have slashes.");
    assert.equal((await at.call("app.state")).records, null);
    // A conversation that calls now cannot be kept, and its agent hears so.
    const refused = await two.hook({
      hook_event_name: "UserPromptSubmit",
      prompt: "$lemon app Read the limits",
      turn_id: "turn",
    });
    assert.match(refused.hookSpecificOutput.additionalContext, /the call could not be saved/);

    // The next host cannot begin on such a folder, and the window has the reason.
    assert.ok(await ends(await hostOf(at.root)), "it was there");
    await waitFor(() => at.states.at(-1)?.state === "failed", {
      label: "the end of the tries",
      timeout: 40_000,
    });
    assert.equal(at.states.at(-1).why?.code, "start.failed.readOnly");
    await one.says("The dates have dots too.");
  } finally {
    become(true);
  }
  await at.window.ask("again");
  await two.calls("Read the limits");
  await isSaid("The dates have dots too.");
  assert.equal(await said("The dates have slashes."), 1);
  const { calls } = await at.call("app.state");
  assert.deepEqual(calls.map(({ id }) => id).sort(), [one.id, two.id].sort());
});
