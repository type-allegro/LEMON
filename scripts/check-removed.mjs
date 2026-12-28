#!/usr/bin/env node
// Every test file that is no longer here has a row in docs/removed-tests.md, and what a row names
// as its replacement is here. A row says it with files or with a reason: a section number alone
// does not lead a reader to a test.
// A published copy has neither the history of the extension nor the list, and no test went from it.
//   node scripts/check-removed.mjs [--self-test]
import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync, statSync } from "node:fs";

const LIST = "docs/removed-tests.md";
/** The last commit with the code of the extension. */
const FROM = "7a077de4";
const isTest = (path) =>
  /\.(test|audit|e2e)\.(ts|tsx|mts|mjs|js)$/.test(path) ||
  /^host\/(.*\/)?tests\/.*\.rs$/.test(path);

/** Whether `path` is here: a file, a folder with a test in it, or a pattern that finds one of both. */
export function isHere(path) {
  const found = path.includes("*") ? globSync(path) : [path].filter((one) => existsSync(one));
  return found.some(
    (one) =>
      !statSync(one).isDirectory() ||
      globSync(one.replace(/[\\/]$/, "") + "/**/*").some((file) =>
        isTest(file.replaceAll("\\", "/")),
      ),
  );
}

/** The rows of the tables: the paths before, and the text that says what covers them now. */
export function rowsOf(text) {
  return text.split("\n").flatMap((line, at) => {
    if (!line.startsWith("|") || /^\|\s*-/.test(line)) return [];
    const [before, now = ""] = line.slice(1, -1).split("|");
    const paths = [...before.matchAll(/`([^`]+)`/g)].map(([, path]) => path);
    return paths.length === 0 ? [] : [{ line: at + 1, paths, now: now.trim() }];
  });
}

/** What is wrong with `rows`, when `gone` are the tests that went and `is` knows the files. */
export function problems(rows, gone, is = isHere) {
  const listed = new Set(rows.flatMap((row) => row.paths));
  const found = gone.filter((path) => !listed.has(path)).map((path) => `${path}: no row`);
  for (const { line, paths, now } of rows) {
    const words = now.replace(/`[^`]*`/g, "").replace(/[\d.,;:()\s]|\b(and|to)\b/g, "");
    if (words === "" && !now.includes("`")) found.push(`line ${line}: names no test and no reason`);
    for (const [, path] of now.matchAll(/`([^`]+)`/g))
      if (/^[\w.-]+\/[\w./*-]*$/.test(path) && !is(path))
        found.push(`line ${line}: ${path} is not here`);
    for (const path of paths) if (is(path)) found.push(`line ${line}: ${path} is still here`);
  }
  return found;
}

function selfTest() {
  const text = [
    "| Test | Now |",
    "| --- | --- |",
    "| `a/one.test.ts`<br>`a/two.test.ts` | 7.12, 11.7 |",
    "| `a/three.test.ts` | `b/three.test.ts` and `b/` |",
    "| `a/four.test.ts` | Nothing has to |",
    "| `a/five.test.ts` | The same: `b/gone.test.ts` |",
  ].join("\n");
  const here = new Set(["b/three.test.ts", "b/", "a/four.test.ts"]);
  const rows = rowsOf(text);
  const found = problems(rows, ["a/one.test.ts", "a/six.test.ts"], (path) => here.has(path));
  const wanted = [
    "a/six.test.ts: no row",
    "line 3: names no test and no reason",
    "line 5: a/four.test.ts is still here",
    "line 6: b/gone.test.ts is not here",
  ];
  // The files as they are: this script, a folder with tests and one without, and patterns.
  const real = {
    "scripts/check-removed.mjs": true,
    "scripts/check-*.mjs": true,
    "scripts/no-such-*.mjs": false,
    "tests/app/": true,
    "tests/no-such-folder/": false,
    "docs/": false,
  };
  for (const [path, is] of Object.entries(real))
    if (isHere(path) !== is) found.push(`${path}: ${is ? "is here" : "has no test"}`);
  if (JSON.stringify(found) !== JSON.stringify(wanted)) {
    console.error("REMOVED: self-test FAIL\n" + found.join("\n"));
    process.exit(1);
  }
  console.log("REMOVED: self-test PASS");
}

function knows(commit) {
  try {
    execFileSync("git", ["cat-file", "-e", `${commit}^{commit}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

if (process.argv.includes("--self-test")) selfTest();
else if (!existsSync(LIST) && !knows(FROM))
  console.log("REMOVED: PASS, this copy begins after the tests that went");
else {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
  const lines = (text) => text.split("\n").filter(Boolean);
  const ever = new Set([
    ...lines(git("ls-tree", "-r", "--name-only", FROM)),
    ...lines(
      git("log", "--no-renames", "--diff-filter=D", "--name-only", "--format=", `${FROM}..HEAD`),
    ),
  ]);
  const gone = [...ever].filter((path) => isTest(path) && !existsSync(path)).sort();
  const rows = rowsOf(readFileSync(LIST, "utf8"));
  const found = problems(rows, gone);
  if (found.length > 0) {
    console.error(found.join("\n") + `\nREMOVED: FAIL ${found.length} in ${LIST}`);
    process.exit(1);
  }
  console.log(`REMOVED: PASS ${gone.length} tests that went, ${rows.length} rows`);
}
