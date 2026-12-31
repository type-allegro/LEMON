// A file of 20,000 lines and a set of 1,000 files scroll with at most 33 ms between two pictures for
// 95 of 100 of them (docs/desktop.md section 17).
import assert from "node:assert/strict";
import { test } from "node:test";
import { slowScreen } from "../pace.ts";
import { file, lines, listOf, openSet, textOf, windows } from "./window.mjs";

const inWindow = windows();
const MOST_MS = 33;
const FRAMES = 240;

/** Scrolls by a step in every frame, and gives the time that 95 of 100 frames stay under. */
const scrolled = (page, step) =>
  lines(page)
    .locator(".ui-virtual")
    .evaluate(
      (box, { step, FRAMES }) =>
        new Promise((resolve) => {
          const times = [];
          const from = box.scrollTop;
          let last = performance.now();
          const next = (now) => {
            times.push(now - last);
            last = now;
            if (times.length > FRAMES) {
              const sorted = times.slice(1).sort((a, b) => a - b);
              const p95 = sorted[Math.floor(sorted.length * 0.95)];
              resolve({ p95, longest: sorted.at(-1), moved: box.scrollTop - from });
              return;
            }
            box.scrollTop += step;
            requestAnimationFrame(next);
          };
          requestAnimationFrame(next);
        }),
      { step, FRAMES },
    );
const drawnRows = (page) => page.locator(".code-view .ui-diff-line").count();
/** How far it went and how few rows are drawn, and at the end the time. */
const check = async (t, page, { p95, longest, moved }, atLeast) => {
  t.diagnostic(`p95 ${p95.toFixed(1)} ms, longest ${longest.toFixed(1)} ms, ${moved} px`);
  assert.ok(moved > atLeast, `it moved ${moved} px`);
  assert.ok((await drawnRows(page)) < 120);
  if (slowScreen) return t.skip(slowScreen);
  assert.ok(p95 <= MOST_MS, `p95 is ${p95} ms`);
};

test("a file of 20,000 lines", (t) => {
  const all = Array.from(
    { length: 20_000 },
    (_, i) => `  const value${i} = read("${i}", { deep: true });`,
  );
  const next = all.map((line, i) => (i % 3 === 0 ? line.replace("deep", "far") : line));
  const big = file("src/big.mjs", { added: 6667, removed: 6667 });
  return inWindow(
    {
      answers: {
        "changes.list": listOf(big),
        "changes.file": textOf("src/big.mjs", all.join("\n"), next.join("\n")),
      },
    },
    async (view, page) => {
      await openSet(view, "step:budget");
      await check(t, page, await scrolled(page, 400), 90_000);
    },
  );
});

test("a set of 1,000 files", (t) => {
  const files = Array.from({ length: 1000 }, (_, i) => file(`src/part${i % 20}/file${i}.mjs`));
  const before = Array.from({ length: 30 }, (_, i) => `const n${i} = ${i};`);
  return inWindow(
    {
      answers: {
        "changes.list": listOf(...files),
        "changes.file": textOf(
          "src/any.mjs",
          before.join("\n"),
          before.with(15, "fifteen();").join("\n"),
        ),
      },
    },
    async (view, page) => {
      await openSet(view, "step:budget");
      await check(t, page, await scrolled(page, 120), 25_000);
    },
  );
});
