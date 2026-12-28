// The computer goes off (docs/desktop.md section 16.1): what the disk holds then, taken at any moment of
// the play of play.mjs, is a data folder that opens, and LEMON goes on from there. Synthetic data only.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CLAUDE, CODEX, claude, codex, dice, play, settled, stops, world } from "./play.mjs";
import { appHost, attachWindow, cleanup, ensureHost, scratch, waitFor } from "./support.mjs";
import { copiesData, goesOn, halts, hostOf } from "./system.mjs";

ensureHost();

const SEED = Number(process.env.STABLE_SEED ?? 1);
/**
 * What the window shows of the transcripts of `calls`, in the order of each: prompts and messages, and
 * the edits. Who changed a file is found out while it happens, so of the edits only those of the tools
 * have to be there: a host that reads of them later can credit a command with a file of somebody else.
 */
async function written(call, project, calls) {
  const { events } = await call("app.events", { project, limit: 500 });
  const of = (id, kinds) => events.filter((one) => one.call === id && kinds.includes(one.kind));
  return {
    words: calls.map((id) => [id, of(id, ["prompt", "message"]).map(({ text }) => text.text)]),
    edits: calls.map((id) => of(id, ["edit"]).map(({ files }) => files.join())),
  };
}
/** Whether `list` has all of `some` in their order. */
const holds = (list, some) => {
  let next = 0;
  for (const one of list) if (one === some[next]) next += 1;
  return next === some.length;
};

test("a data folder copied at any moment opens, and goes on", async (t) => {
  const clean = cleanup(t);
  const at = await world(clean);
  const chance = dice(SEED);
  const copies = [];
  let over = false;
  const playing = play(at).finally(() => (over = true));
  while (!over) {
    await delay(chance.between(50, 1000));
    const host = await hostOf(at.root);
    if (over || host === null) continue;
    const root = join(clean.dir(scratch("copy")), "data");
    await halts(host);
    try {
      // Every other one without the shared memory of the store, which the power takes along.
      copiesData(at.root, root, { withShared: copies.length % 2 === 0 });
    } finally {
      await goesOn(host);
    }
    copies.push(root);
  }
  await playing;
  await settled(at);
  assert.ok(copies.length > 8, `${copies.length} copies`);

  let calls = 0;
  for (const [n, root] of copies.entries()) {
    const about = `STABLE_SEED=${SEED}, copy ${n}`;
    const host = await appHost(t, { root, clean });
    const window = await attachWindow(t, root);
    const call = (method, params = {}) => host.client.rpc(method, params);
    const state = await call("app.state");
    assert.equal(state.records, null, `${about}: the store is whole`);
    const called = state.calls.map(({ id }) => id).sort();
    calls = Math.max(calls, called.length);
    if (called.length) {
      const [project] = state.projects;
      const expected = await written(at.call, at.project, called);
      const tools = expected.edits.map((list) => list.filter((path) => path.startsWith("src/")));
      let found;
      const isThere = async () => {
        found = await written(call, project.id, called);
        return (
          JSON.stringify(found.words) === JSON.stringify(expected.words) &&
          tools.every((some, of) => holds(found.edits[of], some))
        );
      };
      await waitFor(isThere, { timeout: 20_000, interval: 200, label: about }).catch(() => {
        assert.deepEqual(found, { ...expected, edits: tools }, about);
      });
      const [agent, conversation] = called[0].split("/");
      const plan = {
        title: "After it",
        replace: "new",
        features: [{ name: "On", steps: [{ id: "a", name: "On", size: 1 }] }],
      };
      await call("plan.set", { agent, conversation, plan, change: "after-1" });
      assert.equal(
        (await call("app.state", { project: project.id })).plan.title,
        "After it",
        about,
      );
    }
    await window.close();
    await host.stop();
    const db = new DatabaseSync(join(root, "journal.sqlite"), { readOnly: true });
    assert.deepEqual({ ...db.prepare("PRAGMA integrity_check").get() }, { integrity_check: "ok" });
    db.close();
  }
  assert.equal(calls, 3, "the last copies hold every conversation");
  t.diagnostic(`${copies.length} copies`);
});

test("after a closed lid the same host goes on with its window and what waits in it", async (t) => {
  const at = await world(cleanup(t));
  const [one, two] = [claude(at, CLAUDE), codex(at, CODEX)];
  await one.starts("startup");
  await one.calls("Read dates");
  await two.begins();
  await two.calls("Read the limits");
  const waiting = [];
  for (const talk of [one, two]) {
    const text = `node ${talk.id.split("/")[0]}.mjs`;
    const wanted = await talk.wants(text, "");
    const hook = talk.hook({ hook_event_name: "PermissionRequest", ...wanted.payload });
    waiting.push({ text, hook });
  }
  const open = async () =>
    (await at.call("app.state")).requests.filter(({ state }) => state === "open");
  await waitFor(async () => (await open()).length === 2, { label: "both requests" });

  // Longer than a host stays without a window (section 3.2), which is what its clock says when it is
  // the first to go on.
  const host = await hostOf(at.root);
  const stopped = await stops(at);
  await delay(15_000);
  await goesOn(host);
  await delay(700);
  for (const one of stopped) if (one !== host) await goesOn(one);
  await delay(1500);
  assert.equal(await hostOf(at.root), host, "no other host");
  const cards = await open();
  assert.equal(cards.length, 2, "both wait for the person");
  for (const [n, { text, hook }] of waiting.entries()) {
    const card = cards.find((one) => JSON.stringify(one).includes(text));
    const params = { approval: card.id, decision: "allow", change: `lid-${n}` };
    await at.window.ask("asks", { method: "approval.decide", params });
    assert.equal((await hook)?.hookSpecificOutput?.decision?.behavior, "allow", text);
  }
});
