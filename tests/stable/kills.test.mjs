// The play of play.mjs while one of its processes is killed with SIGKILL at moments that a seed draws
// (docs/desktop.md chapter 16): at the end the window shows, and the store holds, what they do when
// nothing disturbs it. A seed names the process too, by its hundred. `STABLE_SEED=<n>` runs one alone,
// `STABLE_RUNS=<n>` that many for the host.
import assert from "node:assert/strict";
import { test } from "node:test";
import { kills } from "./play.mjs";
import { PLAY, plays } from "./played.mjs";
import { ensureHost } from "./support.mjs";
import { differences, withoutBreaks } from "./told.mjs";

ensureHost();

const KILLED = ["host", "hook", "mcp", "window", "agent", "computer", "lid"];
/** How many plays each of the others has. A lid is closed for 90 s. */
const OTHERS = { hook: 6, mcp: 6, window: 6, agent: 6, computer: 6, lid: 3 };
/** Fewer kills of the host than this say too little. A play has 8 to 20 of them. */
const LEAST = 200;

const { STABLE_SEED, STABLE_RUNS } = process.env;
const runs = Number(STABLE_RUNS ?? 20);
const seeds = STABLE_SEED
  ? [Number(STABLE_SEED)]
  : KILLED.flatMap((who, of) =>
      Array.from({ length: of ? OTHERS[who] : Math.min(runs, 99) }, (_, n) => of * 100 + n + 1),
    );
// More plays of the host than its hundred holds follow after all others.
if (!STABLE_SEED) for (let n = 99; n < runs; n += 1) seeds.push(KILLED.length * 100 + n - 98);
const killedBy = (seed) => KILLED[Math.floor(seed / 100)] ?? "host";

test("a play is the same whatever is killed meanwhile", { concurrency: 5 }, async (t) => {
  let quiet;
  await t.test("undisturbed", PLAY, async (t) => {
    quiet = await plays(t);
    assert.deepEqual(quiet.wrong, []);
  });
  assert.ok(quiet, "nothing to compare with");
  const counts = Object.fromEntries(KILLED.map((who) => [who, 0]));
  /** What still runs of the hosts that were killed. */
  const left = [];
  // The longest first: a closed lid.
  seeds.sort((a, b) => (killedBy(b) === "lid") - (killedBy(a) === "lid"));
  await Promise.all([
    t.test("undisturbed once more", PLAY, async (t) => {
      const again = await plays(t);
      assert.deepEqual(differences(quiet.rows, again.rows), []);
    }),
    ...seeds.map((seed) => {
      const who = killedBy(seed);
      return t.test(`${who} killed, STABLE_SEED=${seed}`, PLAY, async (t) => {
        const { at, rows, count, wrong } = await plays(t, (at) => kills(at, who, seed));
        counts[who] += count;
        // The agents and the window live, so what nobody holds here is of a host that was killed.
        for (const { command } of await at.forgotten())
          left.push(`STABLE_SEED=${seed}: ${command}`);
        t.diagnostic(`STABLE_SEED=${seed}: ${count} kills of the ${who}`);
        assert.ok(count > 0, "nothing was killed");
        assert.deepEqual(wrong, []);
        const of = ["agent", "computer"].includes(who) ? withoutBreaks : (all) => all;
        const found = differences(of(quiet.rows), of(rows));
        assert.deepEqual(found, [], `STABLE_SEED=${seed} runs this one alone`);
      });
    }),
  ]);
  t.diagnostic(`kills: ${JSON.stringify(counts)}`);
  assert.deepEqual(left, [], "a program that a killed host had begun stands still for ever");
  if (!STABLE_SEED && !STABLE_RUNS) assert.ok(counts.host >= LEAST, `${counts.host} of the host`);
});
