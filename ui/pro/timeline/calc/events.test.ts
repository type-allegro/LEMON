import { describe, expect, it } from "vitest";
import { clipKindOf, isBenchmark } from "./events.ts";
import { made, NOON } from "./madeEvents.ts";

describe("a command that measures speed", () => {
  it.each([
    "npm run bench",
    "pnpm bench -- --years 5",
    "yarn run benchmark",
    "node bench/report.mjs 5",
    "node --expose-gc ./benches/parse.js",
    "python3 tools/benchmark_io.py",
    "cd app && npm run bench:report",
    "NODE_ENV=production node bench.mjs",
    "cargo bench --bench parse",
    "cargo run --release --bin bench",
    "go test -bench=. ./...",
    "make benchmarks",
    "hyperfine 'ls -l'",
    "./scripts/bench.sh",
  ])("is a benchmark: %s", (command) => expect(isBenchmark(command)).toBe(true));

  it.each([
    "npm start",
    "node scripts/report.mjs --out bench/out.txt",
    "git add bench/report.mjs",
    "rm -rf bench",
    "npm run workbench",
    "npm install benchmark",
    "",
    undefined,
  ])("is none: %s", (command) => expect(isBenchmark(command)).toBe(false));

  it("has a clip of its own kind, and a check stays a check", () => {
    const text = { code: "event.line", args: { text: "npm run bench" }, text: "npm run bench" };
    expect(clipKindOf(made(1, "run", NOON, { text }))).toBe("bench");
    expect(clipKindOf(made(1, "check", NOON, { text }))).toBe("check");
    expect(clipKindOf(made(1, "run", NOON))).toBe("run");
    expect(clipKindOf(made(1, "message", NOON, { text }))).toBeNull();
  });
});
