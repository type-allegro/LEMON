// The helper that ends processes for every suite (processes.mjs): it ends those of a test and all below
// them, and never the one that has their number by now. On every system. Synthetic processes only.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { scratch } from "../host.mjs";
import {
  below,
  end,
  endBelow,
  fromProc,
  fromPs,
  isRunning,
  nameOf,
  processes,
} from "./processes.mjs";

/** A program that starts `deep` programs, each below the last, says their numbers and stays. */
const STAYS = `
const { spawn } = require("node:child_process");
const deep = Number(process.argv[1]);
const say = (pids) => console.log([process.pid, ...pids].join(" "));
if (deep === 0) say([]);
else spawn(process.execPath, ["-e", process.env.STAYS, deep - 1], {
  stdio: ["ignore", "pipe", "ignore"], detached: true, windowsHide: true,
}).stdout.once("data", (line) => say([String(line).trim()]));
setInterval(() => {}, 1000);`;

/** Starts them. Answers the child and the names of all, the first one first. */
async function line(t, deep) {
  const before = Date.now();
  const child = spawn(process.execPath, ["-e", STAYS, deep], {
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, STAYS },
    windowsHide: true,
  });
  const after = Date.now();
  let names = [];
  t.after(async () => {
    await endBelow(child.pid, { by: after, itself: true });
    for (const name of names) await end(name);
  });
  const [said] = await once(child.stdout, "data");
  names = await Promise.all(String(said).trim().split(" ").map(Number).map(nameOf));
  assert.equal(names.length, deep + 1);
  return { child, names, before, after };
}
/** Waits until those alone still run: what is ended is gone a moment later. */
async function onlyRun(names, expected) {
  let left;
  for (const end = Date.now() + 10_000; Date.now() < end; await delay(20)) {
    const run = await Promise.all(names.map(isRunning));
    left = names.filter((_, n) => run[n]);
    if (left.length <= expected.length) break;
  }
  assert.deepEqual(left, expected);
}

test("the table says who runs, since when, below whom and with which words", async (t) => {
  const { child, names, before, after } = await line(t, 1);
  const all = await processes();
  const [first, second] = names.map((name) => all.find(({ process }) => process === name));
  assert.deepEqual([first.pid, first.parent], [child.pid, process.pid]);
  assert.equal(second.parent, first.pid);
  assert.match(first.name, /node/i);
  assert.ok(first.command.includes("setInterval(() => {}, 1000);"), first.command);
  // Linux counts in hundredths of a second, macOS in seconds.
  assert.ok(first.made >= before - 1100 && first.made <= after, `${before} ${first.made} ${after}`);
  assert.ok(second.made >= first.made);
  assert.deepEqual((await below([child.pid])).sort(), names.toSorted());
});

test("a process is ended alone, and only when it began in time", async (t) => {
  const { child, names, before, after } = await line(t, 1);
  // As one that has the number of another that ended.
  const isGone = once(child, "exit");
  assert.equal(await end(child.pid, { by: before - 5000 }), false);
  assert.equal(await end(`${child.pid}@1`), false);
  assert.deepEqual(await endBelow(child.pid, { by: before - 5000, itself: true }), []);
  await onlyRun(names, names);
  assert.equal(await end(child.pid, { by: after }), true);
  await isGone;
  await onlyRun(names, [names[1]]);
  assert.equal(await end(names[0]), false, "it is gone");
  assert.equal(await end(names[1]), true);
  await onlyRun(names, []);
});

test("all below a process are ended, and it too when that is asked", async (t) => {
  const { child, names } = await line(t, 3);
  assert.deepEqual((await endBelow(names[1])).sort(), names.slice(2).sort());
  await onlyRun(names, names.slice(0, 2));
  const isGone = once(child, "exit");
  assert.deepEqual((await endBelow(names[0], { itself: true })).sort(), names.slice(0, 2).sort());
  await isGone;
  await onlyRun(names, []);
  assert.deepEqual(await endBelow(names[0], { itself: true }), []);
});

test("what Linux writes of a process is read, whatever its name holds", (t) => {
  const folder = scratch("proc");
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const now = 1_800_000_000_000;
  writeFileSync(join(folder, "uptime"), "1000.00 1.00\n");
  const has = (pid, name, state, parent, began, args) => {
    mkdirSync(join(folder, String(pid)));
    const stat = `${pid} (${name}) ${state} ${parent}${" 0".repeat(17)} ${began} 0 0\n`;
    writeFileSync(join(folder, String(pid), "stat"), stat);
    writeFileSync(join(folder, String(pid), "cmdline"), args.map((one) => `${one}\0`).join(""));
  };
  has(6, "k) R 1 (w", "S", 2, 10, []);
  has(7, "MainThread) R 1 (b", "S", 1, 90_000, ["/bin/a b", "serve"]);
  has(8, "gone", "Z", 7, 95_000, []);
  mkdirSync(join(folder, "9"));
  const [system, one, ...more] = fromProc(folder, now);
  assert.deepEqual(more, []);
  assert.deepEqual([system.parent, system.name, system.command], [2, "k) R 1 (w", ""]);
  const { made, ...rest } = one;
  const expected = { process: "7@90000", pid: 7, parent: 1, name: "a b" };
  assert.deepEqual(rest, { ...expected, command: "/bin/a b serve" });
  // It began 900 s after the start of the computer, which was 1000 s ago.
  assert.ok(made <= now - 100_000 && made > now - 100_050, `${made}`);
});

test("what ps prints of a process is read", () => {
  const text = [
    "    1     0 Ss   Sat Dec  5 09:07:01 2026     /sbin/launchd",
    "  812     1 S+   Sat Dec 26 12:34:56 2026     /usr/bin/node a.mjs --root /tmp/a b",
    "  813   812 Z+   Sat Dec 26 12:34:57 2026     (node)",
    "",
  ].join("\n");
  const [first, second, ...more] = fromPs(text);
  assert.deepEqual(more, []);
  assert.deepEqual([first.pid, first.parent, first.name], [1, 0, "launchd"]);
  const made = new Date(2026, 11, 26, 12, 34, 56).getTime();
  const { process: name, command } = second;
  assert.deepEqual([second.made, name], [made, `812@${made}`]);
  assert.equal(command, "/usr/bin/node a.mjs --root /tmp/a b");
});
