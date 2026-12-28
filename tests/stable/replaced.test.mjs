// Windows with other builds come while the old host, the hooks and the MCP servers of the agents work
// (docs/desktop.md section 3.3), and the old host or the new window is killed at any moment of it. Windows
// writes over no program that runs: at the end there is one host, of the last build, with all that the
// agents did, and what ran under another name is gone after the next start. `STABLE_SEED=<n>` runs one
// alone. Synthetic data only.
import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { buildOf } from "../../desktop/host/install.ts";
import { dice } from "./play.mjs";
import { PLAY, plays } from "./played.mjs";
import { binary, ensureHost, waitFor } from "./support.mjs";
import { ends, hostOf, isFree, only } from "./system.mjs";
import { differences } from "./told.mjs";

ensureHost();

const WHOLE = ["lemonade-host.exe", "lemonade.exe", "version"];
/** How long until the next build comes (ms). */
const NEXT = [500, 3500];
const { STABLE_SEED } = process.env;
const seeds = STABLE_SEED ? [Number(STABLE_SEED)] : [1, 2, 3, 4, 5, 6];

/** Brings windows with other builds until `stop`, which tells how many. */
function replaces(at, seed) {
  const chance = dice(seed);
  at.disturbed = true;
  let over = false;
  let count = 0;
  const running = (async () => {
    while (!over && !at.closed) {
      await delay(chance.between(...NEXT));
      if (over || at.closed) break;
      count += 1;
      const folder = join(at.dir, `build ${count}`);
      mkdirSync(folder);
      const next = join(folder, "lemonade-host.exe");
      copyFileSync(binary, next);
      appendFileSync(next, `build ${count}`);
      const old = await hostOf(at.root);
      at.bundled = next;
      const rest = chance.between(0, 200);
      const comes = at.window.dies(rest);
      if (chance.next() < 0.7) {
        // While the new window looks for it, asks it to end, or installs its own.
        await delay(rest + chance.between(0, 900));
        if (chance.next() < 0.5 && old !== null) await ends(old);
        else {
          await at.window.hand.kill();
          await comes;
          await at.window.dies(chance.between(0, 300));
        }
      }
      await comes;
    }
  })();
  return {
    async stop() {
      over = true;
      await running;
      return count;
    },
  };
}

test(
  "a play is the same while windows with other builds replace its host",
  {
    ...only.windows("elsewhere a program that runs is replaced like any other file"),
    concurrency: 3,
  },
  async (t) => {
    const options = { isInstalled: true };
    let quiet;
    await t.test("undisturbed", PLAY, async (t) => {
      quiet = await plays(t, null, options);
      assert.deepEqual(quiet.wrong, []);
    });
    assert.ok(quiet, "nothing to compare with");
    await Promise.all(
      seeds.map((seed) =>
        t.test(`other builds come, STABLE_SEED=${seed}`, PLAY, async (t) => {
          const { at, rows, count, wrong } = await plays(t, (at) => replaces(at, seed), options);
          const bin = () => readdirSync(join(at.root, "bin")).sort();
          t.diagnostic(`STABLE_SEED=${seed}: ${count} builds; then in bin: ${bin().join(", ")}`);
          assert.ok(count > 1, "nothing was replaced");
          assert.deepEqual(wrong, []);
          assert.deepEqual(differences(quiet.rows, rows), []);
          // A window works with an older host that has work until that is over.
          const last = buildOf(at.bundled);
          const isLast = async () => (await at.call("hello").catch(() => null))?.build === last;
          await waitFor(isLast, { timeout: 60_000, label: "the host of the last window" }).catch(
            async (error) =>
              assert.fail(
                `${error.message}\n${JSON.stringify([last, await at.call("hello").catch(String), (await at.call("app.state").catch(() => null))?.running, at.states.slice(-4)])}\n${at.log.slice(-8).join("\n")}`,
              ),
          );
          assert.deepEqual(at.missing, [], "every hook found its program");
          // The agents end, and with them their servers.
          for (const { player } of [at.claude, at.codex]) await player.closes();
          await waitFor(async () => (await at.left()).length === 0, { label: "their servers" });
          // Windows has a program for a moment longer than the last process that ran it.
          const old = () => bin().filter((name) => !WHOLE.includes(name));
          await waitFor(() => old().every((name) => isFree(join(at.root, "bin", name))), {
            label: "the end of what ran under another name",
          });
          await at.window.dies(0);
          await waitFor(() => old().length === 0, { label: "the next start to delete them" }).catch(
            () => {},
          );
          assert.deepEqual(bin(), WHOLE, at.log.slice(-8).join("\n"));
        }),
      ),
    );
  },
);
