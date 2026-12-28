#!/usr/bin/env node
// Measures how quick LEMON is as it is given out: every row of the table in chapter 17 of
// docs/desktop.md, on an unpacked package. It works in folders of its own, changes no settings of an
// agent, calls no model and leaves no process.
//
//   node scripts/measure.mjs [--package=<unpacked package>] [--only=<row,…>] [--idle=<minutes>]
//                            [--out=<folder>] [--runs=<n>] [--debug]
//
// --runs takes at most so many runs of each kind and --debug takes a package with a debug host. Both
// are for the tests of this script. The table says so, and says it of an --idle below an hour too. It
// ends with 1 when a limit is missed, with 2 when it could not measure, and with 3 when it met every
// limit with less than the table asks for.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { useWorktreeTemp } from "./measure/env.mjs";
import { underLoad } from "./measure/load.mjs";
import { judge } from "./measure/numbers.mjs";
import { NoPackage, openPackage, usualPlace } from "./measure/package.mjs";
import { computer, displayOf, verdict, writeResults } from "./measure/report.mjs";

const ROWS = ["hooks", "call", "actions", "commands", "answers", "repository", "frames", "idle"];
const SCREEN = "1600x1000x24";
/** The minutes of the idle row. */
const HOUR = 60;

function fail(text) {
  console.error(text);
  process.exit(2);
}

function options() {
  const text = { type: "string" };
  const known = { package: text, only: text, idle: text, out: text, runs: text };
  let values;
  try {
    ({ values } = parseArgs({ options: { ...known, debug: { type: "boolean" } } }));
  } catch (error) {
    fail(error.message);
  }
  const number = (name, usual) => {
    const value = values[name] === undefined ? usual : Number(values[name]);
    if (!(value > 0)) fail("--" + name + " takes a number above 0.");
    return value;
  };
  const only = values.only?.split(",").filter(Boolean) ?? ROWS;
  const strange = only.filter((name) => !ROWS.includes(name));
  if (strange.length > 0 || only.length === 0)
    fail("--only takes " + ROWS.join(", ") + ". " + strange.join(", ") + " is none of them.");
  return {
    folder: resolve(values.package ?? usualPlace()),
    rows: ROWS.filter((name) => only.includes(name)),
    out: resolve(values.out ?? "target/measure"),
    idle: number("idle", HOUR),
    most: number("runs", Infinity),
    debug: values.debug === true,
  };
}

const asked = options();
let pack;
try {
  pack = openPackage(asked.folder, { debug: asked.debug });
} catch (error) {
  if (!(error instanceof NoPackage)) throw error;
  fail(error.message);
}

// Without a screen the window gets one that is only in memory. It has no graphics card.
if (
  process.platform === "linux" &&
  !process.env.DISPLAY &&
  asked.rows.some((one) => one !== "hooks")
) {
  const args = [
    "-a",
    "-s",
    "-screen 0 " + SCREEN,
    process.execPath,
    fileURLToPath(import.meta.url),
  ];
  const env = {
    ...process.env,
    LEMONADE_MEASURE_DISPLAY: "Xvfb " + SCREEN + ", drawn by the processor",
  };
  const again = spawnSync("xvfb-run", [...args, ...process.argv.slice(2)], {
    stdio: "inherit",
    env,
  });
  if (again.error) fail("There is no display, and xvfb-run is not installed.");
  process.exit(again.status ?? 2);
}

useWorktreeTemp();
// The connections to the host go through the program of the package too.
process.env.LEMON_TEST_HOST = pack.host;

const began = new Date().toISOString();
const say = (text) => console.log("  " + text);
const lines = [];
const failed = [];
const real = [];
// All of them first: one that cannot be loaded ends this before anything was measured for nothing.
const rows = new Map();
for (const name of asked.rows) rows.set(name, await import("./measure/row-" + name + ".mjs"));
for (const [name, row] of rows) {
  console.log(row.about);
  const runs = (usual) => Math.min(usual, asked.most);
  if (row.real) real.push(row.real);
  try {
    const { result, load } = await underLoad(() => row.run({ pack, runs, say, idle: asked.idle }));
    for (const line of result) {
      const judged = { row: name, ...judge(line), load };
      lines.push(judged);
      if (judged.met === false) console.log("  MISSED: " + judged.what);
    }
  } catch (error) {
    console.error(error);
    failed.push({ row: name, why: String(error.message).split("\n")[0] });
  }
}
const warnings = [];
if (asked.debug) warnings.push("Debug host (--debug). Its times say nothing about LEMON.");
if (asked.most < Infinity)
  warnings.push("At most " + asked.most + " runs of each kind (--runs). Too few to say anything.");
if (asked.rows.includes("idle") && asked.idle < HOUR)
  warnings.push(
    "Idle for " +
      asked.idle +
      " minutes (--idle) and not for an hour. Too short for memory that grows.",
  );
const missed = lines.filter(({ met }) => met === false);
writeResults(asked.out, {
  ...{ about: pack.about, computer: computer(), display: displayOf(), began, warnings },
  ...{ ended: new Date().toISOString(), rows: asked.rows, idleMinutes: asked.idle },
  ...{ missed: missed.map(({ id }) => id), failed, real, lines },
});
console.log("\n" + resolve(asked.out, "measure.md"));
const { text, code } = verdict({ failed, missed, lines, warnings });
const part =
  asked.rows.length < ROWS.length ? " (only the rows " + asked.rows.join(", ") + ")" : "";
console.log(text + part);
process.exit(code);
