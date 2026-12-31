// scripts/measure.mjs (docs/desktop.md chapter 17): the arithmetic on values whose answer is known, the
// table, and the row without a window against a package made here from the debug host. How quick LEMON
// is, only a package that is given out can say.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sent, standInHost } from "./app/stand-in-host.mjs";
import { cleanup, ensureHost, runHook, rustEnv, scratch } from "./app/support.mjs";
import {
  judge,
  lineThrough,
  middleRound,
  percentile,
  statOf,
} from "../scripts/measure/numbers.mjs";
import { openPackage } from "../scripts/measure/package.mjs";
import { BUNDLE, PROGRAM } from "../scripts/package/macos.mjs";
import { listProcesses, withNeedle } from "../scripts/measure/processes.mjs";
import { verdict, written } from "../scripts/measure/report.mjs";
import { riseOf } from "../scripts/measure/row-idle.mjs";

test("every row can be loaded, with the words of the window it looks for", async () => {
  const folder = join(import.meta.dirname, "..", "scripts", "measure");
  const rows = readdirSync(folder).filter((name) => /^row-.*\.mjs$/.test(name));
  assert.ok(rows.length >= 8, rows.join(" "));
  for (const name of rows) {
    const { id, about, run } = await import("../scripts/measure/" + name);
    assert.deepEqual([typeof id, typeof about, typeof run], ["string", "string", "function"], name);
  }
});

const upTo = (n) => Array.from({ length: n }, (_, i) => i + 1);

test("the median and the 95th percentile are values that were measured", () => {
  // Out of order, as they come.
  assert.equal(percentile([9, 1, 5], 50), 5);
  assert.equal(percentile([4, 1, 3, 2], 50), 2);
  assert.equal(percentile(upTo(100).reverse(), 95), 95);
  assert.equal(percentile(upTo(200), 95), 190);
  // Of ten values the 95th percentile is the highest.
  assert.equal(percentile(upTo(10), 95), 10);
  assert.equal(statOf("most", [3, 8, 2]), 8);
  assert.equal(statOf("average", [1, 2, 6]), 3);
  assert.equal(statOf("median", []), null);
});

test("of several rounds the one in the middle counts, and not the best", () => {
  const [quick, middle, slow] = [
    [16, 16, 17],
    [40, 16, 16, 25],
    [16, 33, 34],
  ];
  assert.equal(middleRound([slow, quick, middle]), slow);
  assert.equal(middleRound([[16], [50], [17]])[0], 17);
  assert.equal(middleRound([quick, slow]), slow);
  assert.equal(middleRound([quick]), quick);
});

test("memory grows by what an hour would add, however short the time", () => {
  const samples = (minutes, rise) =>
    [0, 1, 2, 3].map((i) => ({
      at: 1_000_000 + (i * minutes * 60_000) / 3,
      megabytes: { host: 20, renderer: 80 + (i * rise) / 3 },
    }));
  // 1 MB of 100 MB in half an hour, and the same in three minutes.
  assert.ok(Math.abs(riseOf(samples(30, 1)).percent - 2) < 1e-6);
  assert.ok(Math.abs(riseOf(samples(3, 1)).percent - 20) < 1e-6);
  assert.equal(riseOf(samples(30, 0)).percent, 0);
  const { from, to } = riseOf(samples(30, 1));
  assert.deepEqual([from.toFixed(3), to.toFixed(3)], ["100.000", "101.000"]);
});

test("the line through the memory rises as much as the memory does", () => {
  assert.deepEqual(lineThrough([0, 1, 2, 3].map((x) => [x, 100 + 2 * x])), {
    slope: 2,
    start: 100,
  });
  assert.equal(lineThrough([0, 1, 2, 3].map((x) => [x, 50])).slope, 0);
  // Up and down by the same is no growth.
  assert.equal(
    lineThrough([
      [0, 1],
      [1, 3],
      [2, 3],
      [3, 1],
    ]).slope,
    0,
  );
  assert.equal(lineThrough([[0, 1]]), null);
  assert.equal(
    lineThrough([
      [2, 1],
      [2, 5],
    ]),
    null,
  );
});

const limits = [
  { stat: "median", most: 1000 },
  { stat: "most", most: 2000 },
];

test("a limit holds for every kind, and the kind that comes nearest to it speaks", () => {
  const quick = { what: "quick", values: [100, 200, 300] };
  const slow = { what: "slow", values: [100, 200, 1900] };
  const line = judge({ id: "x", parts: [quick, slow], limits });
  assert.equal(line.met, true);
  assert.equal(line.speaks, "slow");
  assert.deepEqual([line.runs, line.median, line.most], [6, 200, 1900]);

  const over = judge({
    id: "x",
    parts: [quick, { what: "slow", values: [100, 200, 2001] }],
    limits,
  });
  assert.equal(over.met, false);
  assert.deepEqual(
    over.checks.map(({ stat, met }) => [stat, met]),
    [
      ["median", true],
      ["most", false],
    ],
  );
});

test("what never came, and what was not measured, meets no limit", () => {
  const never = judge({ id: "x", parts: [{ what: "a", values: [1, 1, Infinity] }], limits });
  assert.equal(never.met, false);
  assert.equal(
    judge({
      id: "x",
      parts: [
        { what: "a", values: [1] },
        { what: "b", values: [] },
      ],
      limits,
    }).met,
    false,
  );
  assert.equal(judge({ id: "x", parts: [], limits }).met, false);
  // A line without a limit says only what was found.
  assert.equal(judge({ id: "x", parts: [{ what: "a", values: [9] }] }).met, null);
});

test("the table says which limit was missed, and the script ends with 1", () => {
  const load = { before: { busyPercent: 4, diskMs: 6 }, during: { busyPercent: 31, diskMs: 15 } };
  const how = "from here to there";
  const lines = [
    {
      ...judge({
        id: "a",
        what: "Quick",
        unit: "ms",
        how,
        limits,
        parts: [{ what: "a", values: [5] }],
      }),
      load,
    },
    {
      ...judge({
        id: "b",
        what: "Slow",
        unit: "ms",
        how,
        limits,
        parts: [{ what: "b", values: [3000] }],
      }),
      load,
    },
    {
      ...judge({
        id: "c",
        what: "Lost",
        unit: "ms",
        how,
        limits,
        parts: [{ what: "c", values: [Infinity] }],
      }),
      load,
    },
    // Read beside an empty program, which took 40 ms and 50 ms at p95. A median of 52 ms is 12 over it.
    ...[
      [52, 70],
      [56, 70],
      // Half of the starts are quick, and one in ten is not.
      [52, 500],
    ].map(([ms, slow]) => ({
      ...judge({
        id: "d",
        what: "Beside " + ms + " and " + slow,
        unit: "ms",
        how,
        limits: [
          { stat: "median", most: 15, less: 40 },
          { stat: "p95", most: 25, less: 50 },
        ],
        parts: [{ what: "d", values: [...Array(9).fill(ms), slow] }],
      }),
      load,
    })),
    // The start comes nearest to one limit and the end to the other.
    {
      ...judge({
        id: "e",
        what: "Beside two kinds",
        unit: "ms",
        how,
        limits: [
          { stat: "median", most: 15, less: 40 },
          { stat: "p95", most: 25, less: 50 },
        ],
        parts: [
          { what: "start", values: [...Array(9).fill(54), 60] },
          { what: "end", values: [...Array(9).fill(50), 74] },
        ],
      }),
      load,
    },
  ];
  const text = written({
    ...{
      about: { version: "1.0.0", commit: "abc", hostBuild: "release" },
      computer: {},
      display: "a screen",
    },
    ...{
      began: "now",
      rows: ["x"],
      warnings: ["Too few runs."],
      failed: [],
      real: ["A person."],
      lines,
    },
  });
  assert.match(
    text,
    /^\| Quick \| 1 \| 5 ms \| 5 ms \| 5 ms \| median 1000 ms, most 2000 ms \| yes \| 4 \/ 31 %, 6 \/ 15 ms \|$/m,
  );
  assert.match(text, /^\| Slow \| 1 \| 3000 ms .* \| \*\*NO\*\* \|/m);
  assert.match(text, /^\| Lost \| 1 \| never \| never \| never .* \| \*\*NO\*\* \|/m);
  const beside = (what, said) => {
    const row = text.split("\n").find((one) => one.startsWith("| Beside " + what + " "));
    const limits = " | median 15 ms over the empty one, p95 25 ms over the empty one | ";
    assert.ok(row.includes(limits + said + " |"), row);
  };
  beside("52 and 70", "yes, median over it 12 ms, p95 over it 20 ms");
  beside("56 and 70", "**NO**, median over it 16 ms, p95 over it 20 ms");
  beside("52 and 500", "**NO**, median over it 12 ms, p95 over it 450 ms");
  beside("two kinds (end)", "yes, median over it 14 ms (start), p95 over it 24 ms");
  assert.match(text, /\*\*4 of 7 lines miss their limit\.\*\*/);
  assert.match(text, /Too few runs\./);

  const missed = lines.filter(({ met }) => met === false);
  assert.deepEqual(verdict({ failed: [], missed, lines }), {
    text: "MEASURE: FAIL, 4 of 7 lines miss their limit",
    code: 1,
  });
  assert.deepEqual(verdict({ failed: [], missed: [], lines }), {
    text: "MEASURE: PASS 7 lines",
    code: 0,
  });
  assert.equal(verdict({ failed: [{ row: "idle" }], missed, lines }).code, 2);
  // Too few runs pass nothing, and still miss a limit.
  const warnings = ["Too few runs."];
  assert.deepEqual(verdict({ failed: [], missed: [], lines, warnings }), {
    text: "MEASURE: TRIAL ONLY. Too few runs.",
    code: 3,
  });
  assert.equal(verdict({ failed: [], missed, lines, warnings }).code, 1);
});

/**
 * A folder that looks like an unpacked package, with the debug host and a window that does nothing.
 * On a Mac the program and what belongs to it lie in the bundle.
 */
function madeUp(dir, about = {}) {
  const os = { win32: "windows", linux: "linux", darwin: "macos" }[process.platform];
  const exe = process.platform === "win32" ? ".exe" : "";
  const mac = process.platform === "darwin";
  const contents = join(dir, BUNDLE, "Contents");
  const resources = mac ? join(contents, "Resources") : join(dir, "resources");
  const program = mac ? join(contents, "MacOS", PROGRAM) : join(dir, "lemonade" + exe);
  mkdirSync(join(resources, "bin"), { recursive: true });
  copyFileSync(ensureHost(), join(resources, "bin", "lemonade-host" + exe));
  mkdirSync(join(program, ".."), { recursive: true });
  writeFileSync(program, "");
  const build = {
    version: "0.0.1",
    commit: "0".repeat(40),
    os,
    hostBuild: "debug",
    start: mac ? BUNDLE : "lemonade" + exe,
    ...about,
  };
  writeFileSync(join(mac ? resources : dir, "lemonade-build.json"), JSON.stringify(build));
  return dir;
}

const measure = (args, env = {}) =>
  new Promise((done) =>
    execFile(
      process.execPath,
      [join(import.meta.dirname, "..", "scripts", "measure.mjs"), ...args],
      // On Windows it builds an empty program.
      { env: rustEnv({ LEMON_TEST_HOST: "", ...env }), windowsHide: true },
      (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr }),
    ),
  );

test("a debug build and an empty folder are refused with the way to a package", async (t) => {
  const clean = cleanup(t);
  const pack = madeUp(clean.dir(scratch("pack")));
  const debug = await measure(["--package=" + pack, "--only=hooks"]);
  assert.equal(debug.code, 2);
  assert.match(debug.stderr, /is a debug build/);
  assert.match(debug.stderr, /node scripts\/package\.mjs/);
  assert.equal(openPackage(pack, { debug: true }).about.version, "0.0.1");

  const none = await measure(["--package=" + clean.dir(scratch("none"))]);
  assert.equal(none.code, 2);
  assert.match(none.stderr, /There is no package in/);

  const strange = await measure(["--package=" + pack, "--debug", "--only=hooks,speed"]);
  assert.equal(strange.code, 2);
  assert.match(strange.stderr, /speed is none of them/);
});

test(
  "a folder whose path is too long for Chromium's socket is named",
  { skip: process.platform === "win32" && "Windows has no such socket" },
  async (t) => {
    const clean = cleanup(t);
    const pack = madeUp(clean.dir(scratch("pack")));
    const out = clean.dir(scratch("out"));
    const temp = join(clean.dir(scratch("long")), "x".repeat(80));
    const args = ["--package=" + pack, "--debug", "--only=call", "--runs=1", "--out=" + out];
    // No window is started, so the display is never asked.
    const { code, stderr } = await measure(args, { LEMON_TEST_TEMP: temp, DISPLAY: ":none" });
    assert.equal(code, 2);
    assert.match(stderr, /x{80}.* is too long for Chromium\. Set LEMON_TEST_TEMP to a shorter/);
  },
);

test("the hooks at the start and the end in Cursor do not wait until the host has stored them", async (t) => {
  await ensureHost();
  const clean = cleanup(t);
  const [root, home] = [clean.dir(scratch("root")), clean.dir(scratch("home"))];
  const host = await standInHost(t, root, { "call.event": { never: true } });
  const calls = join(root, "calls", "cursor");
  mkdirSync(calls, { recursive: true, mode: 0o700 });
  for (const [name, event] of [
    ["sessionStart", "start"],
    ["sessionEnd", "end"],
  ]) {
    const payload = sent("cursor", name);
    const conversation = payload.conversation_id ?? payload.session_id;
    const call = { v: 1, agent: "cursor", conversation, cwd: "/work/cli", called: 1000, times: 1 };
    writeFileSync(join(calls, conversation + ".json"), JSON.stringify(call));
    const times = [];
    for (let i = 0; i < 5; i++)
      times.push(
        (await runHook(root, "cursor", payload, { env: { HOME: home, USERPROFILE: home } })).ms,
      );
    await host.hears(() => host.asked("call.event").filter((e) => e.event === event).length === 5);
    // A hook that waits does so for 500 ms each time. One that does not is only late by accident.
    assert.ok(Math.min(...times) < 500, name + ": " + times.map(Math.round).join(", ") + " ms");
  }
});

test("the row of the hooks runs with a debug host, the table names it, and nothing is left", async (t) => {
  const clean = cleanup(t);
  const pack = madeUp(clean.dir(scratch("pack")));
  const [out, work] = [clean.dir(scratch("out")), clean.dir(scratch("work"))];
  const args = ["--package=" + pack, "--only=hooks", "--runs=2", "--debug", "--out=" + out];
  const { code, stdout, stderr } = await measure(args, { LEMON_TEST_TEMP: work });
  const found = JSON.parse(readFileSync(join(out, "measure.json"), "utf8"));
  assert.deepEqual(found.failed, [], stderr);
  // A busy computer may miss a limit with two runs. The script then says so. Two runs pass nothing.
  assert.equal(code, found.missed.length > 0 ? 1 : 3);
  assert.match(stdout, found.missed.length > 0 ? /MEASURE: FAIL, \d+ of/ : /MEASURE: TRIAL ONLY/);
  assert.match(stdout, /only the rows hooks/);
  const ends = found.lines.find(({ id }) => id === "hook.report.codex").parts;
  assert.deepEqual(
    ends.map(({ what }) => what.split(",")[0]),
    ["SessionStart", "SessionEnd"],
  );

  const ids = found.lines.map(({ id }) => id);
  for (const agent of ["claude-code", "codex", "cursor"])
    for (const kind of ["uncalled", "report", "closed"])
      assert.ok(ids.includes("hook." + kind + "." + agent), kind + " of " + agent);
  for (const { id, parts } of found.lines)
    for (const { what, values } of parts) {
      assert.equal(values.length, 2, id + ", " + what);
      assert.ok(
        values.every((ms) => ms > 0 && ms < 60_000),
        id + ", " + what,
      );
    }

  const table = readFileSync(join(out, "measure.md"), "utf8");
  assert.match(table, /Debug host \(--debug\)/);
  assert.match(table, /At most 2 runs of each kind/);
  assert.match(table, /host: debug/);

  assert.deepEqual(readdirSync(work), []);
  assert.deepEqual(withNeedle(work, listProcesses()), []);
});
