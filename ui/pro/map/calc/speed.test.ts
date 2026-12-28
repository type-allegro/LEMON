// The times the map has (docs/desktop.md section 17), on the computer that runs the test.
import { expect, it } from "vitest";
import { layout } from "./files.ts";
import { graphOf, projectOfSize } from "./graph.fixture.ts";
import { layoutNames } from "./names.ts";
import { partOf, visibleFiles, visibleNames } from "./view.ts";

const ROOM = { w: 874, h: 551 };
/** How long this thread has worked, in ms. What other programs take of the computer is not in it. */
const worked = (): number => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};
/**
 * Expects `times` runs, after some to warm up, to work less than `limit` ms each. A busy computer
 * works more slowly too, for whole stretches of runs, so one of three rounds is enough.
 */
function expectBelow(limit: number, times: number, run: (i: number) => unknown): void {
  for (let i = 0; i < 4; i++) run(i);
  let best = Infinity;
  for (let round = 0; round < 3 && best >= limit; round++) {
    const start = worked();
    for (let i = 0; i < times; i++) run(i);
    best = Math.min(best, (worked() - start) / times);
  }
  expect(best).toBeLessThan(limit);
}
/** The runs above are many; on a busy computer they take longer than a test usually may. */
const PATIENCE = 60_000;
const inputOf = (files: number, folders: number) => {
  const graph = graphOf(projectOfSize(files, folders));
  // Everything open: a map with closed clusters has less to do.
  return { graph, project: "demo", room: ROOM, open: new Set(graph.clusters.map((c) => c.node)) };
};

it(
  "lays out 60 folders with 400 files in less than 15 ms",
  () => {
    const input = inputOf(400, 60);
    expect(layout(input).boxes).toHaveLength(60);
    expectBelow(15, 25, () => layout(input));
    expectBelow(15, 25, () => layoutNames(input));
  },
  PATIENCE,
);

it(
  "lays out 10,000 files in 800 folders in less than 150 ms, and finds a part in less than 2",
  () => {
    const input = inputOf(10_000, 800);
    const files = layout(input);
    const names = layoutNames(input);
    expect(files.boxes).toHaveLength(800);
    expectBelow(150, 9, () => layout(input));
    expectBelow(150, 9, () => layoutNames(input));
    const { w, h } = files.bounds;
    const move = (i: number) => ({ x: (-w * (i % 10)) / 10, y: (-h * (i % 7)) / 7 });
    expectBelow(2, 70, (i) =>
      visibleFiles(files, partOf({ level: "files", zoom: 1, ...move(i) }, ROOM)),
    );
    expectBelow(2, 70, (i) =>
      visibleNames(names, partOf({ level: "names", zoom: 0.4, ...move(i) }, ROOM)),
    );
  },
  PATIENCE,
);
