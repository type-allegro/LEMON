// Test suite that runs inside VS Code (tests/ext/vscode.mjs). Compiled to extension/out/test/suite.
// A small runner of its own: no test framework is a dependency of the extension.
// LEMON_TEST_SUITE selects the stand-in host suite (default), the real-host suite, or a suite that has
// only files of its own: looks, runs, kill or a scene suite. The suites of contract 2
// (extension/test/suite/*.test.ts, docs/extension.md section 27.1) each export their `tests` and the
// `suite` they run in, and run after the tests of that suite. A file whose scenes
// took a host root of their own (./hostRoot.ts) leaves LEMON on the run's root again when its last
// test ends, so the next file finds the root and host the run started.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";
import { backToRunRoot } from "./hostRoot";
import { tests as realTests } from "./real";
import { tests as standInTests } from "./tests";

type Test = [string, () => Promise<void>];

/** The tests of one file, in the order they run. */
interface Group {
  file: string;
  tests: Test[];
}

function contractSuites(kind: string): Group[] {
  const out: Group[] = [];
  for (const name of readdirSync(__dirname).sort()) {
    if (!name.endsWith(".test.js")) continue;
    const suite = require(join(__dirname, name)) as { suite?: unknown; tests?: unknown };
    if (suite.suite === kind && Array.isArray(suite.tests))
      out.push({ file: name, tests: suite.tests as Test[] });
  }
  return out;
}

async function lemonApi(): Promise<LemonApi | undefined> {
  const extension = vscode.extensions.getExtension<LemonApi>("type-allegro.lemon-vscode");
  if (!extension) return undefined;
  return extension.isActive ? extension.exports : extension.activate();
}

export async function run(): Promise<void> {
  // A suite named scenes-<area> runs only its own scene files (./scenes.ts): its VS Code run has
  // the time of its own, as the shots of every scene in six looks take minutes.
  const kind = process.env.LEMON_TEST_SUITE ?? "stand-in";
  const own = kind === "real" ? realTests : kind === "stand-in" ? standInTests : [];
  const groups: Group[] = [{ file: "", tests: own }, ...contractSuites(kind)];
  const count = groups.reduce((n, group) => n + group.tests.length, 0);
  // A suite that no file names would pass without running anything.
  if (count === 0) throw new Error(`No test runs in the suite "${kind}".`);
  const failures: string[] = [];
  for (const group of groups) {
    for (const [name, body] of group.tests) {
      const started = Date.now();
      try {
        await body();
        console.log(`  ok   ${name} (${Date.now() - started} ms)`);
      } catch (error) {
        const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
        console.log(`  FAIL ${name}\n${text}`);
        failures.push(name);
      }
    }
    if (group.tests.length === 0 || kind === "stand-in") continue;
    try {
      const lemon = await lemonApi();
      if (lemon) await backToRunRoot(lemon);
    } catch (error) {
      const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
      console.log(`  FAIL back to the run's host root after ${group.file || kind}\n${text}`);
      failures.push(`back to the run's host root after ${group.file || kind}`);
    }
  }
  // Leave nothing open for the next run of the same window.
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  if (failures.length > 0) throw new Error(`${failures.length} failed: ${failures.join("; ")}`);
  console.log(`  ${count} passed`);
}
