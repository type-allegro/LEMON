// The synthetic repository the installed editors open: a small command line program with an entry
// point, four modules that import each other and a test, so the map has something to draw and an
// agent has a file to edit. Nothing in it comes from samples/.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const FILES = {
  "package.json":
    JSON.stringify(
      {
        name: "trip-notes",
        version: "0.1.0",
        private: true,
        type: "module",
        bin: { trip: "bin/trip.js" },
        scripts: { test: "node --test" },
      },
      null,
      2,
    ) + "\n",
  "README.md": "# trip-notes\n\nLists the stops of a trip with their distance and cost.\n",
  "bin/trip.js":
    '#!/usr/bin/env node\nimport { report } from "../src/report.js";\nimport { load } from "../src/store/load.js";\n\nconsole.log(report(load()));\n',
  "src/report.js":
    'import { total } from "./plan/total.js";\nimport { kilometers } from "./format/distance.js";\n\nexport function report(stops) {\n  const lines = stops.map((stop) => stop.name + ": " + kilometers(stop.meters));\n  return [...lines, "Total: " + kilometers(total(stops))].join("\\n");\n}\n',
  "src/plan/total.js":
    "export function total(stops) {\n  return stops.reduce((sum, stop) => sum + stop.meters, 0);\n}\n",
  "src/format/distance.js":
    'export function kilometers(meters) {\n  return (meters / 1000).toFixed(1) + " km";\n}\n',
  "src/store/load.js":
    'import { stops } from "./stops.js";\n\nexport function load() {\n  return stops.filter((stop) => stop.meters > 0);\n}\n',
  "src/store/stops.js":
    'export const stops = [\n  { name: "Harbor", meters: 1200 },\n  { name: "Old mill", meters: 5400 },\n  { name: "Viewpoint", meters: 2300 },\n];\n',
  "test/report.test.js":
    'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { report } from "../src/report.js";\n\ntest("the report ends with the total", () => {\n  const text = report([{ name: "Harbor", meters: 1500 }]);\n  assert.equal(text, "Harbor: 1.5 km\\nTotal: 1.5 km");\n});\n',
};

/** Writes the repository to `dir` and commits it with a synthetic author. */
export function makeWorkspace(dir, env) {
  for (const [name, text] of Object.entries(FILES)) {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Trip Person", "-c", "user.email=person@example.invalid", ...args],
      { cwd: dir, env, encoding: "utf8" },
    ).trim();
  git("init", "--quiet", "--initial-branch=main");
  git("add", "-A");
  git("commit", "--quiet", "-m", "Trip notes");
  return { dir, git, files: Object.keys(FILES) };
}
