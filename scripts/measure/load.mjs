// What else the computer does while a row runs (docs/desktop.md chapter 17). A number that was taken on
// a busy computer says so. Windows has no load average, so the share of its cores is counted too.
import { open, rm } from "node:fs/promises";
import { cpus, freemem, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { percentile } from "./env.mjs";

const count = () =>
  cpus().reduce(
    (sum, { times }) => {
      const all = Object.values(times).reduce((a, b) => a + b, 0);
      return { all: sum.all + all, idle: sum.idle + times.idle };
    },
    { all: 0, idle: 0 },
  );
const share = (from, to) =>
  to.all === from.all ? 0 : 1 - (to.idle - from.idle) / (to.all - from.all);

/** How long the disk takes to confirm a small write, in ms: the host waits so for what it stores. */
async function writeOf(path) {
  const file = await open(path, "w");
  try {
    await file.write("x".repeat(4096));
    const began = performance.now();
    await file.sync();
    return performance.now() - began;
  } finally {
    await file.close();
  }
}
const middle = (times) => Number(percentile(times, 50).toFixed(1));

const average = () => (process.platform === "win32" ? null : Number(loadavg()[0].toFixed(1)));
const free = () => Number((freemem() / 2 ** 30).toFixed(1));
const percent = (part) => Math.round(part * 100);

/** The time between two writes while a row runs, so that they are no load themselves. */
const WRITES = 5000;

/** Runs `body` and answers with the load before it, over one second, and during it. */
export async function underLoad(body) {
  // Where the boxes stand: another folder can be on another disk, or in memory.
  const path = join(process.env.LEMON_TEST_TEMP ?? tmpdir(), "measure-write-" + process.pid);
  const first = count();
  await delay(1000);
  const from = count();
  const times = [await writeOf(path), await writeOf(path), await writeOf(path)];
  const before = {
    busyPercent: percent(share(first, from)),
    diskMs: middle(times),
    loadAverage: average(),
    freeGiB: free(),
  };
  const began = Date.now();
  let highest = 0;
  let last = from;
  const during = [];
  const disk = setInterval(async () => during.push(await writeOf(path)), WRITES);
  const watch = setInterval(() => {
    const now = count();
    highest = Math.max(highest, share(last, now));
    last = now;
  }, 1000);
  try {
    const result = await body();
    const load = {
      ...{ busyPercent: percent(share(from, count())), highestPercent: percent(highest) },
      ...{ diskMs: middle(during.length > 0 ? during : [await writeOf(path)]) },
      ...{ loadAverage: average(), freeGiB: free() },
      seconds: Math.round((Date.now() - began) / 1000),
    };
    return { result, load: { before, during: load } };
  } finally {
    clearInterval(watch);
    clearInterval(disk);
    await rm(path, { force: true });
  }
}
