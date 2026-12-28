// Other programs hold files of the data folder for moments (docs/desktop.md chapter 16), as a virus
// scanner, an indexer and a backup do on Windows: what is held can be neither written nor renamed nor
// removed, and often not even read. Nothing is lost by it, nothing is there twice, the window comes up
// with its own host, and no hook takes longer than the contract lets it. `STABLE_SEED=<n>` draws other
// files, moments and times. Synthetic data only.
import assert from "node:assert/strict";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { buildOf, installBinary } from "../../desktop/host/install.ts";
import { installedBinary } from "../../desktop/host/paths.ts";
import { SettingsStore } from "../../desktop/settings/store.ts";
import { sent } from "../app/stand-in-host.mjs";
import { heldSoFar, holds, lurks, readyToHold } from "../win/hold.mjs";
import { CLAUDE, claude, dice, pressesAgain, projectOf, world } from "./play.mjs";
import { PLAY, plays } from "./played.mjs";
import {
  appWindow,
  binary,
  bundled,
  cleanup,
  ensureHost,
  makeRepo,
  runHook,
  scratch,
  waitFor,
} from "./support.mjs";
import { ends, homeOf, hostOf, only } from "./system.mjs";
import { differences } from "./told.mjs";

ensureHost();
const windows = only.windows("elsewhere an open file can be renamed, written and removed");

const SEED = Number(process.env.STABLE_SEED ?? 1);
/** For how long another program holds a file (ms). */
const HELD = [5, 300];
/** The longest a hook may take whatever happens (docs/desktop.md section 7.2). */
const LONGEST = 2500;

/** What the others may do meanwhile, and for how long the file is held. */
const drawn = (chance) => ({
  share: chance.next() < 0.5 ? "None" : "Read",
  ms: chance.between(...HELD),
});

/** Plays `all` with `play`, `most` of them at a time. */
async function atOnce(most, all, play) {
  const left = [...all];
  const next = async () => {
    for (let one; (one = left.shift());) await play(one);
  };
  await Promise.all(Array.from({ length: most }, next));
}

// ---- the programs -------------------------------------------------------------------------------

const WHOLE = ["lemonade-host.exe", "lemonade.exe", "version"];
/** What an install makes in `bin`, one after the other. */
const MADE = [
  /^lemonade-host\.exe\.[0-9a-f]+\.tmp$/,
  /^lemonade-host\.exe$/,
  /^version\.[0-9a-f]+\.tmp$/,
  /^lemonade\.exe\.[0-9a-f]+\.tmp$/,
];

for (const [name, isUpdate] of [
  ["the first time", false],
  ["over another build", true],
])
  test(
    `the window has its own host while others hold what is installed ${name}`,
    windows,
    async (t) => {
      await readyToHold();
      const chance = dice(SEED + (isUpdate ? 50 : 0));
      const wrong = [];
      const left = [];
      const rounds = Array.from({ length: 12 }, (_, round) => ({ round, ...drawn(chance) }));
      await atOnce(3, rounds, async ({ round, share, ms }) => {
        const clean = cleanup(t);
        const root = join(clean.dir(scratch("held")), "data");
        const program = installedBinary(root, "win32");
        if (isUpdate) {
          const other = join(clean.dir(scratch("other")), "lemonade-host.exe");
          copyFileSync(binary, other);
          appendFileSync(other, "another build");
          const put = { bundled: other, root, version: "0.0.1", platform: "win32", log: () => {} };
          const { action } = await installBinary({ ...put, shutdown: async () => {} });
          assert.equal(action, "copied");
        }
        const names = MADE[round % MADE.length];
        const about = `STABLE_SEED=${SEED}, round ${round}: ${names.source} held for ${ms} ms, sharing ${share}`;
        const heldHere = async () =>
          (await heldSoFar()).filter(({ path }) => path.startsWith(root)).length;
        const before = await heldHere();
        await lurks(join(root, "bin"), names, { share, ms, within: 4000 });
        const window = await appWindow(t, { root, clean, start: false });
        await window.link.start();
        const { state } = window.link.current;
        const hello = state === "ready" ? await window.call("hello", {}) : null;
        // The computer's own scanner looks at a new program first, so whoever opens it waits a moment.
        const isHeld = await waitFor(async () => (await heldHere()) > before, {
          timeout: 3000,
        }).catch(() => false);
        if (hello?.build !== buildOf(bundled()) || buildOf(program) !== buildOf(bundled()))
          wrong.push(
            `${about}${isHeld ? "" : " (nothing was held)"}: ${JSON.stringify(window.link.current)}`,
          );
        // The next window, with nobody who holds anything.
        await delay(ms + 100);
        await window.link.close();
        const next = await appWindow(t, { root, clean });
        assert.equal(next.link.current.state, "ready", about);
        const more = readdirSync(join(root, "bin")).filter((name) => !WHOLE.includes(name));
        // One that ran as the old host ended goes at the start after it.
        left.push(
          ...more.filter((name) => name.endsWith(".tmp")).map((name) => `${about}: ${name}`),
        );
      });
      assert.deepEqual(wrong, []);
      assert.deepEqual(left, [], "what an install could not finish is gone after the next one");
    },
  );

// ---- what the window and the hook write and read ------------------------------------------------

test("a setting is kept that was changed while others held the file", windows, async (t) => {
  await readyToHold();
  const chance = dice(SEED + 1);
  const file = join(cleanup(t).dir(scratch("held")), "settings.json");
  writeFileSync(file, "{}\n");
  const lost = [];
  for (let round = 0; round < 16; round += 1) {
    const { share, ms } = drawn(chance);
    const mode = round % 2 ? "lite" : "pro";
    assert.equal(await holds(file, { share, ms }), "held");
    new SettingsStore(file, () => {}).change({ mode });
    await delay(ms + 50);
    if (new SettingsStore(file, () => {}).current.mode !== mode)
      lost.push(`round ${round}: held for ${ms} ms, sharing ${share}`);
  }
  assert.deepEqual(lost, [], `STABLE_SEED=${SEED}`);
});

test("a call opens the window while others hold app.json", windows, async (t) => {
  await readyToHold();
  const chance = dice(SEED + 2);
  const clean = cleanup(t);
  const root = join(clean.dir(scratch("held")), "data");
  const { dir, repo } = makeRepo();
  clean.dir(dir);
  mkdirSync(root, { recursive: true });
  const mark = join(root, "opened");
  const script = `require("node:fs").appendFileSync(${JSON.stringify(mark)}, process.argv.at(-1) + "\\n")`;
  // What follows the two dashes is for the script: the hook adds the words of a call.
  const args = ["-e", script, "--"];
  const app = { v: 1, program: process.execPath, args, version: "0.0.1", at: 1 };
  const file = join(root, "app.json");
  writeFileSync(file, JSON.stringify(app));
  const home = homeOf(root, () => dir);
  const env = { HOME: home, USERPROFILE: home };
  const lost = [];
  const times = [];
  for (let round = 0; round < 16; round += 1) {
    const { share, ms } = drawn(chance);
    const conversation = `held-${round}`;
    const more = { session_id: conversation, cwd: repo };
    const payload = sent("claude-code", "UserPromptExpansion", more);
    assert.equal(await holds(file, { share, ms }), "held");
    const { code, stdout, ms: took } = await runHook(root, "claude-code", payload, { env });
    assert.equal(code, 0);
    times.push(Math.round(took));
    const isOpened = () =>
      existsSync(mark) && readFileSync(mark, "utf8").includes(`claude-code/${conversation}`);
    const isThere = await waitFor(isOpened, { timeout: 3000 }).catch(() => false);
    if (!isThere)
      lost.push(`round ${round}: held for ${ms} ms, sharing ${share}: ${stdout.trim()}`);
  }
  t.diagnostic(`the hooks took ${times.join(", ")} ms`);
  assert.deepEqual(lost, [], `STABLE_SEED=${SEED}`);
  assert.ok(Math.max(...times) < LONGEST, `${times}`);
});

test("a report is kept that comes while others hold a file of its call", windows, async (t) => {
  await readyToHold();
  const chance = dice(SEED + 3);
  const at = await world(cleanup(t));
  const one = claude(at, CLAUDE);
  await one.starts("startup");
  await one.calls("Read dates");
  at.project = await projectOf(at);
  const steps = [{ id: "read", name: "Read dates", size: 1 }];
  await one.tool("set_plan", { title: "Read dates", features: [{ name: "Dates", steps }] });
  assert.deepEqual(at.refused, [], "nobody held anything yet");
  const live = join(at.root, "calls", "live");
  const lost = [];
  for (let round = 0; round < 12; round += 1) {
    const { share, ms } = drawn(chance);
    const files = {
      "the file of the call": join(at.root, "calls", "claude-code", `${CLAUDE}.json`),
      "the file of its process": join(
        live,
        readdirSync(live).find((name) => name.endsWith(".json")),
      ),
    };
    const what = Object.keys(files)[round % 2];
    const before = at.refused.length;
    assert.equal(await holds(files[what], { share, ms }), "held");
    const now = { op: "now", step: "read", text: `Round ${round}` };
    await one.tool("report_progress", { changes: [now] });
    const { plan } = await at.call("app.state", { project: at.project });
    const isKept = JSON.stringify(plan).includes(now.text);
    if (!isKept || at.refused.length > before)
      lost.push(
        `round ${round}: ${what} held for ${ms} ms, sharing ${share}: ${at.refused.slice(before)}`,
      );
    await delay(ms);
  }
  assert.deepEqual(lost, [], `STABLE_SEED=${SEED}`);
});

// ---- the whole play -----------------------------------------------------------------------------

/** Every file below a folder, none while it is not there. */
const filesOf = (root) =>
  !existsSync(root)
    ? []
    : readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map(({ parentPath, name }) => join(parentPath, name));

/** Holds files of the data folder at moments that `seed` draws until `stop` is called. */
function holding(at, seed) {
  const chance = dice(seed);
  const [spool, calls, bin] = ["spool", "calls", "bin"].map((name) => join(at.root, name));
  at.disturbed = true;
  let over = false;
  let count = 0;
  const takes = async (path, how) => {
    if (path === undefined) return "missing";
    const said = await holds(path, how);
    if (said === "held") count += 1;
    return said;
  };
  const one = (list) => list[chance.between(0, list.length)];
  const acts = {
    /** A host has its store open and shares nothing of it: it is held when one host ended. */
    async store(how) {
      const host = await hostOf(at.root);
      if (host === null || !(await ends(host))) return;
      const file = join(at.root, one(["journal.sqlite", "journal.sqlite", "journal.sqlite-wal"]));
      for (const until = Date.now() + 200; Date.now() < until;)
        if ((await takes(file, how)) === "held") break;
    },
    /** What a hook leaves there lives for some milliseconds. */
    spool: (how) => lurks(spool, /\.json(\.tmp)?$/, { ...how, within: 200 }),
    live: (how) => lurks(join(calls, "live"), /\.(json|ready|tmp)$/, { ...how, within: 200 }),
    calls: async (how) => takes(one(filesOf(calls)), how),
    app: (how) => takes(join(at.root, "app.json"), how),
    programs: (how) => takes(join(bin, one(WHOLE)), how),
    any: async (how) => takes(one(filesOf(at.root)), how),
  };
  void pressesAgain(at);
  const running = (async () => {
    while (!over && !at.closed) {
      await delay(chance.between(10, 250));
      if (!over && !at.closed) await acts[one(Object.keys(acts))](drawn(chance));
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
  "a play is the same while other programs hold its files",
  { ...windows, concurrency: 3 },
  async (t) => {
    await readyToHold();
    let quiet;
    await t.test("undisturbed", PLAY, async (t) => {
      quiet = await plays(t);
      assert.deepEqual(quiet.wrong, []);
    });
    assert.ok(quiet, "nothing to compare with");
    await Promise.all(
      Array.from({ length: 6 }, (_, n) => SEED * 100 + n).map((seed) =>
        t.test(`files are held, seed ${seed}`, PLAY, async (t) => {
          const { at, rows, count, wrong } = await plays(t, (at) => holding(at, seed));
          // The hook of a request waits for the person.
          const own = at.hooks.filter(({ event }) => event !== "PermissionRequest");
          const slow = own.filter(({ ms }) => ms > LONGEST);
          const longest = Math.max(...own.map(({ ms }) => ms));
          const here = (await heldSoFar()).filter(({ path }) => path.startsWith(at.root));
          const kinds = Map.groupBy(here, ({ path }) =>
            basename(path).replace(/^\d+-.*\.json/, "*.json"),
          );
          const said = [...kinds].map(([name, list]) => `${name} ${list.length}`).join(", ");
          t.diagnostic(
            `held ${here.length} (${count} by name): ${said}; the longest hook ${longest} ms`,
          );
          assert.ok(here.length > 20, `${here.length} files were held`);
          assert.deepEqual(wrong, []);
          assert.deepEqual(differences(quiet.rows, rows), []);
          assert.deepEqual(slow, []);
          assert.deepEqual(at.refused, []);
        }),
      ),
    );
  },
);
