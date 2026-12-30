// One request, two answers (docs/desktop.md sections 7.8 to 7.13): the window and the terminal answer in
// the same moment, and the host ends around an answer. The agent gets one answer or decides by its own
// question, the card says what the agent did, and none waits for nobody. Synthetic data only.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CLAUDE, CODEX, claude, codex, dice, isFollowed, projectOf, world } from "./play.mjs";
import { cleanup, ensureHost, waitFor } from "./support.mjs";
import { ends as endsNow, hostOf, isAlive, processOf } from "./system.mjs";

ensureHost();

const SEED = Number(process.env.STABLE_SEED ?? 1);
/** For how long a hook looks for the next host (docs/desktop.md section 7.2), and what a busy computer adds. */
const NEXT_HOST = 20_000 + 5_000;
/** How a card says a decision. */
const HOW = { allow: "allowed", deny: "denied" };

/** A project with both agents called, and what a round of the tests needs. */
async function desk(t) {
  const at = await world(cleanup(t));
  const [one, two] = [claude(at, CLAUDE), codex(at, CODEX)];
  await one.starts("startup");
  await one.calls("Read dates");
  at.project = await projectOf(at);
  await at.window.ask("shows", { project: at.project });
  await two.begins();
  await two.calls("Read the limits");
  // A card that ended says for some seconds how.
  const open = async () =>
    (await at.call("app.state")).requests.filter(({ state }) => state === "open");
  /**
   * An agent asks: its call, its hook, the ID of the card once the window shows it, and when its hook
   * ended, null while it waits. A host that began just now has no window yet and sends the hook of a new
   * request away, so it is run until one takes it.
   */
  const asks = async (agent, command) => {
    const wanted = await agent.wants(command, "");
    const shown = async () =>
      (await open()).find((card) => JSON.stringify(card).includes(command))?.id;
    for (;;) {
      let over = null;
      const hook = agent.hook({ hook_event_name: "PermissionRequest", ...wanted.payload });
      const said = hook.then((answer) => {
        over = Date.now();
        return answer?.hookSpecificOutput?.decision ?? null;
      });
      let id;
      const isTaken = async () => (id = await shown()) !== undefined || over !== null;
      await waitFor(isTaken, { interval: 5, label: `the card of ${command}` });
      if (id !== undefined) return { wanted, id, said, over: () => over };
    }
  };
  /** One click. The host's word, a refusal in its own words, or null when the host went. */
  const clicks = async (id, decision, change) => {
    const params = { approval: id, decision, change };
    try {
      return { taken: await at.window.ask("asks", { method: "approval.decide", params }) };
    } catch (error) {
      return /connection|did not answer/.test(error.message) ? null : { refused: error.message };
    }
  };
  /** One row of the store, also while the next host opens it. */
  const row = (sql, ...values) => {
    const path = join(at.root, "journal.sqlite");
    const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
    try {
      return { ...db.prepare(sql).get(...values) };
    } finally {
      db.close();
    }
  };
  /** How the store says the request ended. */
  const card = (id) => row("SELECT how, ended_by AS place FROM asks WHERE id=?", id);
  /** How many requests were ever asked. */
  const count = () => row("SELECT COUNT(*) AS n FROM asks").n;
  const ends = (id, how, about) =>
    waitFor(() => card(id).how === how, { label: `${about}: ${how}` }).catch((error) => {
      error.message += `, the card says ${JSON.stringify(card(id))}`;
      throw error;
    });
  return { at, one, two, open, asks, clicks, card, count, ends };
}

test("the window and the terminal answer in the same millisecond", async (t) => {
  const { one, open, asks, clicks, card, ends } = await desk(t);
  const chance = dice(SEED);
  const first = { window: 0, terminal: 0 };
  for (let round = 0; round < 32; round += 1) {
    const [here, there] = [round & 1 ? "allow" : "deny", round & 2 ? "allow" : "deny"];
    const about = `STABLE_SEED=${SEED}, round ${round}, ${here} in the window, ${there} in the terminal`;
    const { wanted, id, said } = await asks(one, `node round-${round}.mjs`);
    // The line of the transcript is written some milliseconds after the answer it tells of.
    const lead = chance.between(-500, 10);
    const answers = async (ms, act) => (await delay(Math.max(0, ms)), act());
    const [click] = await Promise.all([
      answers(-lead, () => clicks(id, here, `round-${round}`)),
      answers(lead, there === "allow" ? wanted.runs : wanted.refuses),
    ]);
    const window = await said;
    assert.ok(click, about);
    // What the hook printed is what the click was told. When the terminal was first with another answer,
    // its line can be read after the click and before the hook asks: the hook goes without one then.
    const isOvertaken = click.taken && here !== there && window === null;
    assert.equal(window?.behavior ?? null, click.taken && !isOvertaken ? here : null, about);
    if (click.refused) assert.match(click.refused, /^This request was already .* in Claude Code\./);
    // The agent did what its own record says.
    await ends(id, HOW[there], about);
    if (here !== there || !click.taken) assert.equal(card(id).place, "terminal", about);
    assert.deepEqual(await open(), [], about);
    first[click.taken ? "window" : "terminal"] += 1;
  }
  t.diagnostic(`first was ${JSON.stringify(first)}`);
  assert.ok(first.window > 3 && first.terminal > 3, "one of them was always first");
});

test("a host that ends around an answer leaves one answer", async (t) => {
  const { at, one, two, asks, clicks, card, count, ends, open } = await desk(t);
  const chance = dice(SEED + 1);
  const seen = {
    "the hook had it": 0,
    "stored, and the next host handed it out": 0,
    "not stored, and clicked again": 0,
    "not stored, and answered in the terminal": 0,
  };
  /**
   * Until `is` holds at the next host. The person presses "Start again" meanwhile: a window that lost
   * five hosts within a minute waits for that (section 16.2).
   */
  const atTheNext = (is, label) =>
    waitFor(
      async () => {
        await at.window.ask("again").catch(() => {});
        return is();
      },
      { timeout: NEXT_HOST, label },
    );
  /** Whether the window can answer the request `id`. */
  const isAsked = async (id) => {
    const state = await at.window
      .ask("asks", { method: "app.state", params: {} })
      .catch(() => null);
    return state?.requests.some((one) => one.id === id && one.can.includes("allow"));
  };
  for (let round = 0; round < 32; round += 1) {
    const agent = round & 1 ? one : two;
    const here = round & 2 ? "allow" : "deny";
    const there = round & 4 ? "allow" : "deny";
    const about = `STABLE_SEED=${SEED}, round ${round}, ${agent.id}, ${here} in the window`;
    const { wanted, id, said, over } = await asks(agent, `node round-${round}.mjs`);
    const change = `round-${round}`;
    const host = await hostOf(at.root);
    const click = clicks(id, here, change);
    await delay(chance.next() * 8);
    assert.ok(await endsNow(host), `${about}: it was there`);
    let heard = await click;
    const isStored = card(id).how !== null;
    if (heard) assert.ok(isStored, `${about}: the window heard of an answer that nobody stored`);
    // "A hook whose host went away without letting it go looks for the next host for 20 s and waits on
    // there with the same request" (docs/inside.md section 10). Claude Code asks in its terminal all the
    // while (section 7.1), so the person who saw their click go nowhere can answer there instead.
    const byTerminal = !isStored && agent === one && (round & 8) !== 0;
    if (byTerminal) await (there === "allow" ? wanted.runs() : wanted.refuses());
    else if (!isStored) {
      // Until its hook has found this host, the request is one that waits in the terminal, and a click is
      // refused with those words (sections 7.2 and 7.6): the person clicks again.
      const isAnswered = async () => {
        if (!(await isAsked(id))) return false;
        assert.equal(over(), null, `${about}: its hook waits on`);
        heard = await clicks(id, here, change);
        return heard !== null && !/^This request is in .* now\./.test(heard.refused ?? "");
      };
      await atTheNext(isAnswered, `${about}: the request at the next host`);
      assert.ok(heard.taken, `${about}: ${JSON.stringify(heard)}`);
    }
    // What the host before had stored and could not hand out is the first answer, and counts (7.2).
    await atTheNext(() => over() !== null, `${about}: the end of its hook`);
    const window = await said;
    assert.equal(window?.behavior ?? null, byTerminal ? null : here, about);
    if (window) await (here === "allow" ? wanted.runs() : wanted.obeys(window.message));
    await ends(id, HOW[window ? here : there], about);
    assert.equal(card(id).place, window ? "window" : "terminal", about);
    // The window sends its click once more, with the same change.
    let again = null;
    await atTheNext(
      async () => (again = await clicks(id, here, change)) !== null,
      `${about}: a host`,
    );
    if (window) assert.ok(again.taken, `${about}: the hook had an answer that nobody stored`);
    else assert.match(again.refused ?? "", /^This request was already .* in Claude Code\./, about);
    if (heard) assert.deepEqual(again, heard, about);
    await waitFor(async () => (await open()).length === 0, { label: `${about}: no request` });
    assert.equal(count(), round + 1, `${about}: it was asked once`);
    const { started } = await at.call("hello");
    const how = byTerminal
      ? "not stored, and answered in the terminal"
      : !isStored
        ? "not stored, and clicked again"
        : over() < started
          ? "the hook had it"
          : "stored, and the next host handed it out";
    seen[how] += 1;
  }
  t.diagnostic(`32 kills of the host: ${JSON.stringify(seen)}`);
});

test("an agent that dies while it asks or in a call leaves nothing that waits", async (t) => {
  const { at, one, two, open, asks, card } = await desk(t);
  const callOf = async ({ id }) =>
    (await at.call("app.state")).calls.find((call) => call.id === id);
  for (const [talk, agent] of [
    [one, at.claude],
    [two, at.codex],
  ]) {
    const isOver = (what) =>
      waitFor(async () => (await callOf(talk)).ended !== null, {
        timeout: 15_000,
        label: `${talk.id}: the end of the conversation after ${what}`,
      });
    agent.resumes = (hand) =>
      talk.hook({ hook_event_name: "SessionStart", source: "resume" }, hand);

    const { id, said } = await asks(talk, "node asks.mjs");
    const hook = await processOf(await agent.ask("pid", { name: "hook" }));
    const cut = assert.rejects(said, /The play is over/);
    await agent.player.closes();
    await cut;
    await waitFor(async () => !(await isAlive(hook)), {
      label: `${talk.id}: the end of its hook`,
    });
    await isOver("a request");
    // Its hook ended, or its agent is gone: both are true, and the first that LEMON finds is told.
    const { how } = card(id);
    assert.ok(["gone", "stopped"].includes(how), `${talk.id}: ${how}`);
    assert.deepEqual(card(id), { how, place: "agent" }, talk.id);
    assert.equal((await callOf(talk)).ended.how, "gone", talk.id);
    assert.deepEqual(await open(), [], talk.id);

    // Opened again, it goes on, and dies while a command runs.
    await agent.player.opens();
    await waitFor(async () => (await callOf(talk)).ended === null, { label: `${talk.id} is back` });
    const { runs } = await talk.wants("node long.mjs", "setTimeout(() => {}, 20_000)");
    const work = assert.rejects(runs(), /The play is over/);
    await waitFor(async () => (await agent.ask("pid", { name: "command" })) !== null, {
      label: "the command",
    });
    const command = await processOf(await agent.ask("pid", { name: "command" }));
    await delay(500);
    await agent.player.closes();
    await work;
    assert.ok(await endsNow(command), "its command ran on");
    await isOver("a command");
    const { events } = await at.call("app.events", { project: at.project, limit: 500 });
    const own = events.filter(({ call }) => call === talk.id);
    assert.deepEqual(
      own.filter(({ until }) => until === null),
      [],
      talk.id,
    );
  }
});

test("what changes while an agent waits for its answer is not the work of its command", async (t) => {
  const { at, one, two, asks, clicks, ends } = await desk(t);
  await isFollowed(at);
  const { wanted, id, said } = await asks(one, "node waits.mjs");
  await delay(300);
  writeFileSync(join(at.repo, "notes.md"), "a\nof the person\n");
  await delay(1500);
  // LEMON looks at the folder after every command.
  await two.command("node looks.mjs", "");
  await delay(3500);
  const changed = async () => {
    const { events } = await at.call("app.events", { project: at.project, limit: 500 });
    return events.filter(({ files }) => files.includes("notes.md")).map(({ call }) => call);
  };
  // Whose it is can wait for the end of the call, but no agent has it.
  assert.deepEqual((await changed()).filter(Boolean), []);
  await clicks(id, "allow", "waits-1");
  assert.equal((await said).behavior, "allow");
  await wanted.runs();
  await ends(id, "allowed", "after it");
  await delay(3000);
  // It is told when no call can have made it any more, which a busy computer knows later.
  await waitFor(async () => (await changed()).length > 0, { label: "the change of the person" });
  assert.deepEqual(await changed(), [null], "also after the command ran");
});
