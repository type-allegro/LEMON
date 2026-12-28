// A plan that an agent asks about (docs/desktop.md sections 7.5 and 7.11): `set_plan` with `ask`, as a
// tool and as a command, waits until the person answers, goes on with the next host when one dies, and
// ends when nobody can answer any more. The same for `ask_decision` (section 8.5). Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CLAUDE, CODEX, claude, codex, dice, projectOf, world } from "./play.mjs";
import { cleanup, ensureHost, waitFor } from "./support.mjs";
import { ends, hostOf } from "./system.mjs";

ensureHost();

const SEED = Number(process.env.STABLE_SEED ?? 1);
const STORED = 'Stored the plan "Read dates": 1 feature, 1 step. The plan is at 0%.';
const UNANSWERED =
  "The request ended without an answer. Ask the person in the conversation: the plan stays proposed until its first step begins.";
const plan = {
  title: "Read dates",
  features: [{ name: "Dates", steps: [{ id: "read", name: "Read dates", size: 2 }] }],
  ask: true,
};
/** The same in the place of the plan before it, as the person asked. */
const another = { ...plan, replace: "The person asked for a new plan" };

/** A project with both agents called. Claude Code asks with the tool and Codex with the command. */
async function desk(t) {
  const at = await world(cleanup(t));
  const [one, two] = [claude(at, CLAUDE), codex(at, CODEX)];
  await one.starts("startup");
  await one.calls("Read dates");
  at.project = await projectOf(at);
  await at.window.ask("shows", { project: at.project });
  await two.begins();
  await two.calls("Read the limits");
  const card = async () =>
    (await at.call("app.state")).requests.find(
      ({ kind, state }) => kind === "plan" && state === "open",
    );
  /** The agent asks: the ID of its card, and what the agent hears in the end, with the moment. */
  const asks = async (agent, what = plan) => {
    const call = agent === one ? one.tool("set_plan", what) : two.plan("set", what);
    let answer = null;
    void call.then(
      ({ text, error }) => (answer = { text: text.trim(), error, at: Date.now() }),
      () => {},
    );
    const heard = async () => {
      await waitFor(() => answer !== null, { timeout: 5000, label: `the answer to ${agent.id}` });
      return answer;
    };
    let id;
    const shown = async () => (id = (await card())?.id) !== undefined || answer !== null;
    await waitFor(shown, { label: `the plan of ${agent.id}` });
    assert.equal(answer, null, `${agent.id} has its answer without a person`);
    // The agent waits for the answer, not for the plan to be stored.
    await delay(200);
    return { id, heard };
  };
  return { at, one, two, card, asks };
}

/** A tool of the MCP server of an agent, without the lines of its transcript. */
const calls = (at, agent, name, input = {}) =>
  agent.conversation === CODEX
    ? at.codex.ask("tool", { name, input, meta: { threadId: CODEX }, cwd: at.repo })
    : at.claude.ask("tool", { name, input, cwd: at.repo });

test("an agent that asks about its plan goes on when the window closes", async (t) => {
  const { at, one, two, asks } = await desk(t);
  for (const agent of [one, two]) {
    const { heard } = await asks(agent);
    const closed = Date.now();
    await at.window.closes();
    const said = await heard();
    assert.deepEqual([said.text, said.error], [`${STORED} ${UNANSWERED}`, false], agent.id);
    assert.ok(said.at - closed < 1000, `${agent.id} heard it after ${said.at - closed} ms`);
    await at.window.opens();
    assert.equal((await at.call("plan.show", { workspace: at.project })).state, "proposed");
  }
});

test("an agent that asks about its plan goes on when its conversation is taken out of LEMON", async (t) => {
  const { at, one, two, card, asks } = await desk(t);
  for (const agent of [one, two]) {
    const { heard } = await asks(agent);
    const began = Date.now();
    await at.call("call.forget", {
      call: agent.id,
      change: agent === one ? "forget-1" : "forget-2",
    });
    const said = await heard();
    assert.deepEqual([said.text, said.error], [`${STORED} ${UNANSWERED}`, false], agent.id);
    assert.ok(said.at - began < 1000, `${agent.id} heard it after ${said.at - began} ms`);
    assert.equal(await card(), undefined);
    t.diagnostic(`${agent.id} heard it after ${said.at - began} ms`);
  }
});

test("a plan that is asked about waits for the next host, whichever comes first", async (t) => {
  const { at, one, two, card, asks } = await desk(t);
  const chance = dice(SEED);
  for (let round = 0; round < 8; round += 1) {
    const agent = round & 1 ? two : one;
    const about = `STABLE_SEED=${SEED}, round ${round}, ${agent.id}`;
    // A window that was just opened starts a killed host again at once. A later kill within a minute
    // waits for longer than an agent does (section 16.2).
    await at.window.closes();
    await at.window.opens();
    const { id, heard } = await asks(agent, round ? another : plan);
    const host = await hostOf(at.root);
    await delay(chance.next() * 300);
    assert.ok(await ends(host), `${about}: it was there`);
    await waitFor(async () => (await card().catch(() => null))?.id === id, {
      label: `${about}: its card`,
    });
    await delay(chance.next() * 1500);
    const params = { approval: id, decision: "allow", change: `plan-${round}` };
    await at.window.ask("asks", { method: "approval.decide", params });
    const said = await heard();
    assert.deepEqual(
      [said.text, said.error],
      [`${STORED} The person started the plan. Go on with it in this turn.`, false],
      about,
    );
    // The call had the answer, however often its hosts died: the next one does not tell it again.
    const next = await calls(at, agent, "get_plan");
    assert.match(next.text, /^Plan "Read dates" \(active\)/, about);
    assert.doesNotMatch(next.text, /The person/, about);
  }
});

/** An agent asks with `ask_decision`: the ID of its card, and what the agent hears in the end. */
async function decides(at, agent, question) {
  const call = calls(at, agent, "ask_decision", { question });
  let answer = null;
  void call.then(
    ({ text, error }) => (answer = { text, error, at: Date.now() }),
    () => {},
  );
  let id;
  const shown = async () =>
    (id = (await openQuestions(at)).find(({ title }) => title.text === question)?.id) !== undefined;
  await waitFor(shown, { label: `the question of ${agent.id}` });
  await delay(200);
  assert.equal(answer, null, `${agent.id} has its answer without a person`);
  const heard = async () => {
    await waitFor(() => answer !== null, { timeout: 5000, label: `the answer to ${agent.id}` });
    return answer;
  };
  return { id, heard, hears: () => answer };
}

const openQuestions = async (at) =>
  (await at.call("app.state")).requests.filter(
    ({ kind, state }) => kind === "question" && state === "open",
  );

test("an agent that asks a question goes on when the window closes", async (t) => {
  const { at, one, two } = await desk(t);
  for (const agent of [one, two]) {
    const { id, heard } = await decides(at, agent, `Which unit for ${agent.id}?`);
    const closed = Date.now();
    await at.window.closes();
    const said = await heard();
    assert.deepEqual(
      [said.text, said.error],
      ["No answer (no-host). Use your default, and record it with note_assumption.", false],
      agent.id,
    );
    assert.ok(said.at - closed < 1000, `${agent.id} heard it after ${said.at - closed} ms`);
    t.diagnostic(`${agent.id} heard it after ${said.at - closed} ms`);
    // The next window does not ask what nobody waits for.
    await at.window.opens();
    assert.deepEqual(await openQuestions(at), [], agent.id);
    const { questions } = await at.call("question.list", { workspace: at.project });
    assert.equal(questions.find((question) => question.id === id).state, "cancelled", agent.id);
  }
});

test("a question waits on while the window starts its host again", async (t) => {
  const { at, one, two } = await desk(t);
  for (const agent of [one, two]) {
    const { id, heard, hears } = await decides(at, agent, `Which unit for ${agent.id}?`);
    const host = await hostOf(at.root);
    assert.ok(await ends(host));
    const isBack = async () => {
      const [card] = await openQuestions(at).catch(() => []);
      return card?.id === id && (await hostOf(at.root)) !== host;
    };
    await waitFor(isBack, { label: `the card of ${agent.id}` });
    await delay(1500);
    assert.equal(hears(), null, `${agent.id} waits on`);
    const params = { question: id, answer: "Days", change: `answer-${agent.conversation}` };
    await at.window.ask("asks", { method: "question.answer", params });
    const said = await heard();
    assert.deepEqual([said.text, said.error], ["The person answered: Days", false], agent.id);
  }
});
