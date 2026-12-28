// An agent that is killed while its programs run (docs/desktop.md sections 5.9 and 7.8): alone, as when it
// crashes, and with all below it, as when somebody ends its tree in the Task Manager. Its hooks and its
// MCP server end by themselves, its request goes, the conversation ends once, and nothing of it runs on.
// `STABLE_SEED=<n>` draws other moments. Synthetic data only.
import assert from "node:assert/strict";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { CLAUDE, CODEX, claude, codex, dice, projectOf, world } from "./play.mjs";
import { cleanup, ensureHost, waitFor } from "./support.mjs";
import { belowOf, ends, endsWithAll, isAlive, processOf } from "./system.mjs";

ensureHost();

const SEED = Number(process.env.STABLE_SEED ?? 1);
const ROUNDS = 8;
/** What an agent does when it is killed. */
const DOES = ["request", "tool", "command", "hook"];
/** Until its programs noticed it. They look once a second. */
const NOTICED = 10_000;

/** What an agent does until it is killed; `ready` waits until that began. */
function begins(at, talk, agent, what, round) {
  const name = `${round}-${talk.id.split("/")[0]}`;
  const quiet = (promise) => void promise.catch(() => {});
  if (what === "tool")
    // The server runs since the round began. A plan that nobody may set is refused after the same way.
    return quiet(agent.ask("tool", { name: "get_plan", input: {}, cwd: at.repo }));
  if (what === "hook")
    return quiet(talk.hook({ hook_event_name: "UserPromptSubmit", prompt: `Go on ${name}` }));
  if (what === "command")
    return quiet(
      talk
        .wants(`node long-${name}.mjs`, "setTimeout(() => {}, 60_000)")
        .then((wanted) => wanted.runs()),
    );
  return quiet(
    talk
      .wants(`node asks-${name}.mjs`, "")
      .then(({ payload }) => talk.hook({ hook_event_name: "PermissionRequest", ...payload })),
  );
}

test("an agent that is killed, alone or with all below it, leaves nothing", async (t) => {
  const at = await world(cleanup(t));
  const [one, two] = [claude(at, CLAUDE), codex(at, CODEX)];
  await one.starts("startup");
  await one.calls("Read dates");
  at.project = await projectOf(at);
  await at.window.ask("shows", { project: at.project });
  await two.begins();
  await two.calls("Read the limits");
  const callOf = async ({ id }) =>
    (await at.call("app.state")).calls.find((call) => call.id === id);
  /** How often the records say that a conversation ended. */
  const endsOf = ({ conversation }) => {
    const db = new DatabaseSync(join(at.root, "journal.sqlite"), { readOnly: true });
    try {
      return db
        .prepare(
          `SELECT COUNT(*) AS n FROM events e JOIN sessions s ON s.id=e.session
           WHERE s.agent_session=? AND e.kind='session' AND e.summary LIKE 'Session ended%'`,
        )
        .get(conversation).n;
    } finally {
      db.close();
    }
  };

  const seen = {};
  /** One conversation, killed and opened again as often as there are rounds. */
  const lives = async (talk, agent, chance) => {
    agent.resumes = (hand) =>
      talk.hook({ hook_event_name: "SessionStart", source: "resume" }, hand);
    let before = endsOf(talk);
    for (let round = 0; round < ROUNDS; round += 1) {
      const what = DOES[round % DOES.length];
      const isWhole = round % 8 >= 4;
      const about = `STABLE_SEED=${SEED}, round ${round}: ${talk.id}, ${what}, ${isWhole ? "with all below it" : "alone"}`;
      // The MCP server is there before, as with every agent that has it.
      await agent.ask("tool", { name: "get_plan", input: {}, cwd: at.repo });
      begins(at, talk, agent, what, round);
      const name = { request: "hook", hook: "hook", command: "command" }[what];
      const runs = async () => (name ? agent.ask("pid", { name }) : 1);
      await waitFor(async () => (await runs()) !== null, { interval: 2, label: `${about}: begun` });
      // Anywhere between its start and long after a card is there.
      await delay(chance.between(0, what === "request" || what === "command" ? 900 : 60));
      const killed = await processOf(agent.player.hand.child.pid);
      const command = name === "command" ? await processOf(await runs()) : null;
      const programs = (await belowOf(killed)).filter((of) => of !== command);
      assert.ok(programs.length > 0, `${about}: its server ran`);
      if (isWhole) await endsWithAll(killed);
      await agent.player.closes();
      if (command !== null && !isWhole) assert.ok(await ends(command), `${about}: it ran on`);
      const areGone = async () => !(await Promise.all(programs.map(isAlive))).some(Boolean);
      const began = Date.now();
      await waitFor(areGone, { timeout: NOTICED, label: `${about}: the end of its programs` });
      const took = Date.now() - began;
      await waitFor(async () => (await callOf(talk)).ended !== null, {
        timeout: 15_000,
        label: `${about}: the end of the conversation`,
      });
      const { ended } = await callOf(talk);
      assert.equal(ended.how, "gone", about);
      const { requests } = await at.call("app.state");
      const open = requests.filter(({ call, state }) => call === talk.id && state === "open");
      assert.deepEqual(open, [], about);
      const { events } = await at.call("app.events", { project: at.project, limit: 500 });
      const going = events.filter(({ call, until }) => call === talk.id && until === null);
      assert.deepEqual(going, [], about);
      assert.equal(endsOf(talk), before + 1, `${about}: it ends once`);
      before += 1;
      const kind = `${what} ${isWhole ? "whole" : "alone"}`;
      seen[kind] = Math.max(seen[kind] ?? 0, took);
      await agent.player.opens();
      await waitFor(async () => (await callOf(talk)).ended === null, { label: `${about}: back` });
    }
  };
  await Promise.all([lives(one, at.claude, dice(SEED)), lives(two, at.codex, dice(SEED + 100))]);
  t.diagnostic(`its programs ended at the latest after (ms): ${JSON.stringify(seen)}`);
  for (const { player } of [at.claude, at.codex]) await player.closes();
  await waitFor(async () => (await at.left()).length === 0, {
    timeout: NOTICED,
    label: "the end of all that an agent of this play started",
  });
});
