// One of each (docs/desktop.md section 16.3) with the real window: however calls and starts come together,
// there is one window and one host for a data folder, and every conversation is in it.
// once.test.mjs runs this file, on Linux on a screen of its own. Synthetic data only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { sent } from "../app/stand-in-host.mjs";
import { startHook } from "../app/support.mjs";
import {
  appEnv,
  dispose,
  launch,
  launchSecond,
  makeBox,
  program,
  showLogs,
  waitFor,
} from "../e2e/app.mjs";
import { scratch } from "../host.mjs";
import { dice } from "./play.mjs";
import { ask } from "./support.mjs";
import {
  ON_A_DESK,
  ends,
  goesOn,
  halts,
  hostsAndWindows,
  only,
  ready,
  watchesScreen,
} from "./system.mjs";

const SEED = Number(process.env.STABLE_SEED ?? 1);
const CALLS = { "claude-code": "UserPromptExpansion", codex: "UserPromptSubmit" };
/** How often something is played: seldom where a person sees every window. */
const rounds = (count, onADesk) => (ON_A_DESK ? onADesk : count);

/** The processes of a box: its hosts, and the main processes of the windows that a hook or `starts` opened. */
const processes = (box) => hostsAndWindows({ root: box.root, home: box.person, program });
const noWindow = (box, about = "the end of the window") =>
  waitFor(async () => (await processes(box)).windows.length === 0, about);

/** The file in which a window names the program that starts it again, as it is now. */
const named = (box) => readFileSync(join(box.root, "app.json"), "utf8");

/**
 * The hook of a conversation in which the person typed `/lemon app`: its process, and the name of the
 * conversation once the hook is over.
 */
function hooks(box, n) {
  const agent = n % 2 ? "codex" : "claude-code";
  const conversation = `once-${n}`;
  const cwd = join(realpathSync(box.dir), `project ${n % 3}`);
  mkdirSync(cwd, { recursive: true });
  const payload = sent(agent, CALLS[agent], { session_id: conversation, cwd });
  const { child, done } = startHook(box.root, agent, payload, { env: appEnv(box) });
  const call = done.then(({ code }) => {
    assert.equal(code, 0, conversation);
    return `${agent}/${conversation}`;
  });
  return { pid: child.pid, call };
}
const calls = (box, n) => hooks(box, n).call;

/** Starts the program as a hook and the menu of the desktop do, and does not wait for it. */
function starts(box, words = []) {
  const app = JSON.parse(named(box));
  spawn(app.program, [...app.args, ...words], {
    cwd: box.person,
    env: appEnv(box),
    stdio: "ignore",
    detached: true,
  }).unref();
}

/** What the hook of the conversation `call` starts the program with: its name and when the person called. */
function wordsOf(box, call) {
  const { called } = JSON.parse(readFileSync(join(box.root, "calls", `${call}.json`), "utf8"));
  return ["--call", `${call}@${called}`];
}

/**
 * One window and one host with these conversations, and both stay. A start that found the window there
 * can still be ending when they are looked at first.
 */
async function isOne(box, expected, about) {
  const state = async () => {
    const answer = await ask(box.root, "app.state");
    return (answer?.calls ?? []).map(({ id }) => id).sort();
  };
  const all = [...expected].sort();
  await waitFor(
    async () => {
      const { hosts, windows } = await processes(box);
      return hosts.length === 1 && windows.length === 1 && (await state()).length === all.length;
    },
    `${about}: one window, one host and ${all.length} conversations`,
    30_000,
  ).catch(async (error) => {
    error.message += `, there are ${JSON.stringify({ ...(await processes(box)), calls: await state() })}`;
    throw error;
  });
  assert.deepEqual(await state(), all, about);
  const before = await processes(box);
  await delay(2_000);
  const after = await processes(box);
  assert.deepEqual(after.hosts, before.hosts, `${about}: the host stays`);
  assert.equal(after.windows.length, 1, `${about}: one window stays`);
  assert.ok(before.windows.includes(after.windows[0]), `${about}: it is the same window`);
  return after;
}

/** The project on screen becomes the one of `call`. */
async function shows(box, call) {
  const shown = () =>
    JSON.parse(readFileSync(join(box.root, "app", "settings.json"), "utf8")).project;
  await waitFor(() => shown() === call.project, `the project of ${call.id}`).catch(
    async (error) => {
      const { calls } = await ask(box.root, "app.state");
      const known = calls.map(({ id, called, project }) => ({ id, called, project }));
      error.message += `, there is ${JSON.stringify({ shown: shown(), known })}`;
      throw error;
    },
  );
}

/** So many windows were on the screen since the box began: none came and went again. */
async function wereSeen(box, count, about) {
  const seen = await box.seen();
  if (seen) assert.equal(seen.length, count, `${about}: the windows ${seen.join(", ")}`);
}

/** What the first window left in its data folder, for every box after it on the desk of a person. */
let left = null;
after(
  () => left && rmSync(left, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }),
);

/** Copies a data folder. `cpSync` makes its folders open to everyone, and a host wants them its own. */
function copy(from, to) {
  cpSync(from, to, { recursive: true });
  if (process.platform === "win32") return;
  for (const name of readdirSync(from, { recursive: true })) {
    const one = statSync(join(from, name));
    if (one.isDirectory()) chmodSync(join(to, name), one.mode & 0o777);
  }
}

/** A box in which the window was once, so that a hook knows the program. */
async function box(body, options) {
  await ready();
  const one = makeBox(options);
  try {
    if (left) copy(left, one.root);
    else {
      const { close } = await launch(one);
      await close();
      await noWindow(one);
    }
    if (ON_A_DESK && !left) {
      await ask(one.root, "shutdown");
      await waitFor(async () => (await processes(one)).hosts.length === 0, "the end of the host");
      const kept = scratch("once-kept");
      copy(one.root, kept);
      left = kept;
    }
    one.seen = await watchesScreen(program, one.person);
    await body(one);
  } catch (error) {
    showLogs(one);
    throw error;
  } finally {
    await launchSecond(one, ["--quit"]).catch(() => {});
    for (const window of (await processes(one)).windows) await ends(window);
    await dispose(one);
  }
}

/** What a shell does before it becomes the program: it writes down who started it. */
const RECORDS = 'echo "$PPID" >> "$0" && exec "$@"';

/**
 * Has app.json name the program through a shell that writes down who starts it, and answers whether
 * a process did. A program that hands its call to the window and ends is there for a moment, and a
 * Mac needs longer than that to say which windows a box has. A window that starts names itself again:
 * the windows of the box have done so before this is asked for.
 */
function records(box) {
  const started = join(box.dir, "started");
  const app = JSON.parse(named(box));
  if (app.args[1] !== RECORDS) {
    const args = ["-c", RECORDS, started, app.program, ...app.args];
    writeFileSync(join(box.root, "app.json"), JSON.stringify({ ...app, program: "/bin/sh", args }));
  }
  const written = named(box);
  const did = (pid) =>
    existsSync(started) && readFileSync(started, "utf8").split("\n").includes(String(pid));
  return async (pid) => {
    // The shell writes at once, and a hook stays a fifth of a second after it started it. A computer
    // that stood still meanwhile has the time to write.
    if (!did(pid)) await delay(250);
    const isRead = did(pid) || named(box) === written;
    assert.ok(isRead, "a window named itself while the hook ran: what the hook read is not known");
    return did(pid);
  };
}

/** Looks at the windows of a box until it is asked whether one came that is not among `known`. */
function watches(box, known) {
  let isOver = false;
  let isSeen = false;
  const looks = (async () => {
    while (!isOver) {
      isSeen ||= (await processes(box)).windows.some((one) => !known.has(one));
      await delay(5);
    }
  })();
  return async () => {
    isOver = true;
    await looks;
    return isSeen;
  };
}

/**
 * The conversation `n` calls while `act` closes the window. Answers whether its hook started the
 * program, and the windows there were before. Windows has no such shell: there the windows are looked
 * at while the hook runs.
 */
async function callsInto(box, n, act) {
  const known = new Set((await processes(box)).windows);
  const started = process.platform === "win32" ? watches(box, known) : records(box);
  const hook = hooks(box, n);
  const [call] = await Promise.all([hook.call, act()]);
  return { call, isStarted: await started(hook.pid), known };
}

/** Calls that come at moments within a second. */
function within(one, seed, count) {
  const chance = dice(seed);
  return Promise.all(
    Array.from({ length: count }, async (_, n) => {
      await delay(chance.between(0, 1000));
      return calls(one, n);
    }),
  );
}
const ten = (one, seed) => within(one, seed, 10);

test("ten calls within a second into a closed app", async () => {
  await box(async (one) => {
    await isOne(one, await ten(one, SEED), `STABLE_SEED=${SEED}`);
    await wereSeen(one, 1, `STABLE_SEED=${SEED}`);
  });
});

test("ten calls within a second into an open app", async () => {
  await box(async (one) => {
    starts(one);
    const before = await isOne(one, [], "open");
    const after = await isOne(one, await ten(one, SEED + 1), `STABLE_SEED=${SEED}`);
    assert.deepEqual(after, before, "the same window and the same host");
    await wereSeen(one, 1, `STABLE_SEED=${SEED}`);
  });
});

test("two starts at the same moment", async () => {
  await box(async (one) => {
    for (let round = 0; round < rounds(3, 1); round += 1) {
      starts(one);
      starts(one);
      await isOne(one, [], `round ${round}`);
      assert.equal((await launchSecond(one, ["--quit"])).code, 0);
      await noWindow(one);
      await delay(1_500);
      assert.deepEqual((await processes(one)).windows, [], "nothing starts again by itself");
      await wereSeen(one, round + 1, `round ${round}`);
    }
  });
});

test("the entry of the menu is pressed again and again", async () => {
  await box(async (one) => {
    const chance = dice(SEED + 3);
    const presses = async (count) => {
      for (let n = 0; n < count; n += 1) {
        starts(one);
        await delay(chance.between(0, 400));
      }
    };
    const about = `STABLE_SEED=${SEED}`;
    await presses(5);
    const before = await isOne(one, [], `${about}, closed`);
    await presses(4);
    assert.deepEqual(await isOne(one, [], `${about}, open`), before);
    await wereSeen(one, 1, about);
  });
});

test("two starts after the window was killed", async () => {
  await box(async (one) => {
    const chance = dice(SEED + 4);
    const called = [await calls(one, 0)];
    let open = await isOne(one, called, "opened by its call");
    for (let round = 0; round < rounds(3, 1); round += 1) {
      const wait = chance.between(0, 300);
      const about = `STABLE_SEED=${SEED}, round ${round}, ${wait} ms after the window was killed`;
      assert.ok(await ends(open.windows[0]));
      await delay(wait);
      starts(one);
      starts(one);
      const next = await isOne(one, called, about);
      assert.deepEqual(next.hosts, open.hosts, `${about}: the host waited for the next window`);
      open = next;
      await wereSeen(one, round + 2, about);
    }
  });
});

/**
 * Signing out of the system ends a window like this, without a word: here while it comes up, puts its host
 * into the data folder and starts it. The data folder has no host yet, as after the first setup.
 */
test("a window that a call opened is killed while it comes up", async (t) => {
  await box(async (one) => {
    const chance = dice(SEED + 5);
    const called = [];
    const found = [];
    for (let round = 0; round < rounds(8, 3); round += 1) {
      for (const { hosts } = await processes(one); hosts.length > 0;) await ends(hosts.pop());
      await waitFor(async () => (await processes(one)).hosts.length === 0, "the end of the host");
      rmSync(join(one.root, "bin"), { recursive: true, force: true, maxRetries: 20 });
      const wait = chance.between(0, 2_000);
      const about = `STABLE_SEED=${SEED}, round ${round}, ${wait} ms after its process began`;
      const call = calls(one, round * 2);
      const window = await waitFor(async () => (await processes(one)).windows[0], "the program");
      await delay(wait);
      assert.ok(await ends(window), about);
      called.push(await call);
      found.push((await processes(one)).hosts.length);
      called.push(await calls(one, round * 2 + 1));
      const { windows } = await isOne(one, called, about);
      await ends(windows[0]);
      await noWindow(one);
    }
    t.diagnostic(`hosts at the moment of each kill: ${found.join(", ")}`);
  });
});

/** Without this the second of two starts could take the lock away from the first (desktop/life/turn.ts). */
test(
  "a start waits while another program takes the lock",
  only.unix("Chromium keeps to one window by a file of its own there, and by a window on Windows"),
  async () => {
    await box(async (one) => {
      const folder = join(one.root, "app");
      const lock = () =>
        lstatSync(join(folder, "chromium", "SingletonLock"), { throwIfNoEntry: false });
      // This process is in.
      const turn = new DatabaseSync(join(folder, "starting"));
      turn.exec("BEGIN EXCLUSIVE");
      starts(one);
      await waitFor(async () => (await processes(one)).windows.length === 1, "the program");
      await delay(1_500);
      assert.equal(lock(), undefined, "it waits");
      turn.close();
      await isOne(one, [], "after it");
      assert.ok(lock(), "it has the lock");
      const next = new DatabaseSync(join(folder, "starting"));
      assert.doesNotThrow(() => next.exec("BEGIN EXCLUSIVE"), "it left");
      next.close();
    });
  },
);

test("a call while the window closes", async (t) => {
  await box(async (one) => {
    const chance = dice(SEED + 2);
    const called = [];
    const seen = { "the window had it": 0, "its hook opened the next": 0 };
    for (let round = 0; round < rounds(8, 3); round += 1) {
      if ((await processes(one)).windows.length === 0) starts(one);
      await isOne(one, called, `round ${round}`);
      // The program that closes the window needs this long to ask it.
      const wait = chance.between(0, 600);
      const about = `STABLE_SEED=${SEED}, round ${round}, ${wait} ms after the window was told to close`;
      const closes = launchSecond(one, ["--quit"]);
      await delay(wait);
      const { call, isStarted, known } = await callsInto(one, round, () => closes);
      called.push(call);
      // The window closes as it was told, whoever had the call.
      const windows = async () => (await processes(one)).windows;
      await waitFor(
        async () => !(await windows()).some((window) => known.has(window)),
        `${about}: the end of the window`,
      ).catch(async (error) => {
        error.message += `, there are ${JSON.stringify(await windows())} and it was ${JSON.stringify([...known])}`;
        throw error;
      });
      // Its hook opened the next one, or the window had the call: then the conversation is in the one
      // that is opened after it.
      const isOpened = isStarted || (await windows()).length > 0;
      seen[isOpened ? "its hook opened the next" : "the window had it"] += 1;
      if (!isOpened) starts(one);
      await isOne(one, called, `${about}, ${isOpened ? "opened by its hook" : "opened again"}`);
      await wereSeen(one, round + 2, about);
    }
    t.diagnostic(JSON.stringify(seen));
  });
});

test("calls while the host of an open window stands still", async () => {
  await box(async (one) => {
    starts(one);
    const before = await isOne(one, [], "open");
    let called;
    try {
      assert.ok(await halts(before.hosts[0]));
      called = await within(one, SEED + 6, 3);
    } finally {
      await goesOn(before.hosts[0]);
    }
    const after = await isOne(one, called, `STABLE_SEED=${SEED}`);
    assert.deepEqual(after.windows, before.windows, "the same window");
    await wereSeen(one, 1, `STABLE_SEED=${SEED}`);
  });
});

/** Opens a window that waits for its host, which says nothing: that one takes two seconds to close. */
async function waits(one) {
  starts(one);
  const { hosts } = await isOne(one, [], "open");
  assert.ok(await halts(hosts[0]));
  const first = named(one);
  assert.equal((await launchSecond(one, ["--quit"])).code, 0);
  starts(one);
  await waitFor(async () => (await processes(one)).windows.length === 1, "the next window");
  // The window that closes is one as well: the next is there when it has named itself.
  await waitFor(() => named(one) !== first, "the next window to name itself");
  await delay(1_500);
}
const allGoOn = async (one) => {
  for (const host of (await processes(one)).hosts) await goesOn(host);
};

test("who ends LEMON after a call into a closing window ends it for good", async () => {
  await box(async (one) => {
    try {
      await waits(one);
      const closes = launchSecond(one, ["--quit"]);
      await delay(400);
      const { isStarted } = await callsInto(one, 0, async () => {});
      assert.ok(isStarted, "the call came into the closing window");
      assert.equal((await launchSecond(one, ["--quit"])).code, 0);
      await closes;
      await noWindow(one);
      await delay(2_000);
      assert.deepEqual((await processes(one)).windows, [], "the call opens nothing after it");
    } finally {
      await allGoOn(one);
    }
    // The conversation is not lost: the next window has it.
    starts(one);
    await isOne(one, ["claude-code/once-0"], "the next window");
  });
});

test("calls while a window closes that still waits for its host", async () => {
  await box(async (one) => {
    try {
      await waits(one);
      const [first] = (await processes(one)).windows;
      const closes = launchSecond(one, ["--quit"]);
      await delay(400);
      const called = [calls(one, 0)];
      await delay(400);
      called.push(calls(one, 1));
      await delay(400);
      // The program of the first call was slow to start, and the person starts one without a call.
      starts(one, wordsOf(one, "claude-code/once-0"));
      starts(one);
      const all = await Promise.all(called);
      await closes;
      await allGoOn(one);
      // The host knows the calls while the first window still ends, a while on a busy computer.
      const isGone = async () => !(await processes(one)).windows.includes(first);
      await waitFor(isGone, "the end of the window that was asked to close", 30_000);
      await isOne(one, all, "a window that closed slowly");
      // The last call is on screen, whatever started after it.
      const last = (await ask(one.root, "app.state")).calls.find(({ id }) => id === all[1]);
      await shows(one, last);
      await launchSecond(one, wordsOf(one, all[0]));
      await delay(1_000);
      await shows(one, last);
    } finally {
      await allGoOn(one);
    }
  });
});
