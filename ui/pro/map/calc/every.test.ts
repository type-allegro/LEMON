// Some hundred made-up projects: whatever the graph, nothing lies on anything else and no line runs
// through a box or a name (docs/desktop.md section 12.3).
import { describe, expect, it } from "vitest";
import type { DiffHunk } from "../../../model/diff.ts";
import { callLines } from "./calls.ts";
import { wrongCode, wrongFiles, wrongNames } from "./check.fixture.ts";
import { layoutCode, type SheetFile } from "./code.ts";
import { layout } from "./files.ts";
import { denseProject, graphOf, projectOfSize, randomFrom, type Made } from "./graph.fixture.ts";
import { layoutNames } from "./names.ts";
import type { FileMark, MapInput, Use } from "./types.ts";

const ROOM = { w: 874, h: 551 };
type Random = () => number;
const pick = <T>(random: Random, list: readonly T[]): T =>
  list[Math.min(list.length - 1, Math.floor(random() * list.length))]!;

const paths = (n: number, dir: (i: number) => string, end = ".ts") =>
  Array.from({ length: n }, (_, i) => `${dir(i)}file${i}${end}`);
const LONG = "a-very-long-name-that-goes-on-and-on-until-it-has-exactly-eighty-characters-in";
const deep = (i: number) =>
  Array.from({ length: i % 11 }, (_, k) => `level${k}${k === 9 ? i : ""}/`).join("");

const randomUses = (random: Random, files: readonly string[], n: number) =>
  Array.from({ length: n }, () => [pick(random, files), pick(random, files)] as const).filter(
    ([a, b]) => a !== b,
  );

/** Each kind of project the task names, and others that once went wrong. */
const KINDS: Record<string, (random: Random) => Made> = {
  "a chain": (random) => {
    const files = paths(3 + Math.floor(random() * 30), (i) => `dir${i}/`);
    return {
      files,
      uses: files.slice(1).map((file, i) => [files[i]!, file]),
      entries: [files[0]!],
    };
  },
  "a circle": (random) => {
    const files = paths(2 + Math.floor(random() * 20), (i) =>
      i % 2 ? `src/dir${i}/` : `dir${i}/`,
    );
    return { files, uses: files.map((file, i) => [file, files[(i + 1) % files.length]!]) };
  },
  "one huge folder": (random) => {
    const files = [...paths(300, () => "src/all/"), ...paths(5, (i) => `src/part${i}/`, ".js")];
    return { files, uses: randomUses(random, files, 200) };
  },
  "many entries": (random) => {
    const files = paths(40, (i) => `src/dir${i % 17}/`);
    return { files, uses: randomUses(random, files, 60), entries: files.slice(0, 30) };
  },
  "no uses at all": (random) => ({
    files: paths(1 + Math.floor(random() * 60), (i) => `dir${i % 9}/${i % 4 ? "" : "in/"}`),
    others: ["README.md", "docs/one.md", "docs/two/three.md"],
  }),
  "an empty project": () => ({ files: [] }),
  "only files that are no source": () => ({ files: [], others: ["README.md", "docs/a.md"] }),
  "one file": () => ({ files: ["main.ts"], entries: ["main.ts"] }),
  "long names": (random) => {
    const files = paths(24, (i) => `${LONG}${i % 5}/${LONG}${i % 7}/`).map((path, i) =>
      i % 3 ? path : path.replace(/file(\d+)/, `${LONG}$1`),
    );
    return { files, uses: randomUses(random, files, 30) };
  },
  "Korean names": (random) => {
    const files = paths(20, (i) => `앱/화면${i % 6}/`).map((path) =>
      path.replace("file", "가계부-합계-"),
    );
    return { files, uses: randomUses(random, files, 25) };
  },
  "folders ten deep": (random) => {
    const files = paths(66, deep);
    return { files, uses: randomUses(random, files, 70) };
  },
  "a common folder": (random) => {
    const files = paths(60, (i) => (i % 6 ? `src/dir${i % 23}/` : "src/common/"));
    const common = files.filter((file) => file.includes("common"));
    return { files, uses: files.map((file) => [file, pick(random, common)] as const) };
  },
  "with clusters": (random) => ({ ...projectOfSize(450, 70, 1 + Math.floor(random() * 1e6)) }),
  "dense uses": (random) => ({ ...denseProject(120, 24, 1 + Math.floor(random() * 1e6)) }),
  mixed: (random) => {
    const folders = 2 + Math.floor(random() * 30);
    const dirs = Array.from({ length: folders }, () =>
      Array.from(
        { length: Math.floor(random() * 4) },
        () => `${pick(random, ["a", "b", "src", "lib"])}/`,
      ).join(""),
    );
    const files = paths(4 + Math.floor(random() * 120), () => pick(random, dirs));
    return {
      files,
      uses: randomUses(random, files, Math.floor(random() * files.length * 2)),
      entries: files.filter(() => random() < 0.05),
      tests: random() < 0.5 ? [{ path: "test/a.test.ts", result: "passed" }] : [],
      others: random() < 0.5 ? ["package.json", "a/notes.md", "docs/plan.md"] : [],
    };
  },
};

function marksFor(random: Random, files: readonly string[]): Map<string, FileMark> {
  const marks = new Map<string, FileMark>();
  if (random() < 0.3) return marks;
  const reach = random() < 0.3;
  for (const path of files) {
    if (random() > 0.25) continue;
    const kind = pick(random, ["wait", "edit", "read", "check", "run"] as const);
    marks.set(path, {
      work:
        random() < 0.3
          ? { kind, who: random() < 0.3 ? ["codex", "cursor"] : ["codex"], since: 1, until: null }
          : null,
      next: random() < 0.1,
      change: random() < 0.6 ? { status: "modified", added: 1234, removed: 987 } : null,
      check: random() < 0.2 ? { state: "failed", at: 1 } : null,
      reach: reach ? { how: "direct", names: ["aFunctionWithQuiteALongName"] } : null,
      later: random() < 0.05 ? 1 : null,
    });
  }
  return marks;
}

interface Case {
  made: Made;
  input: MapInput;
  calls: Use[];
}

function caseOf(kind: string, seed: number): Case {
  const random = randomFrom(seed * 7919 + kind.length * 104729);
  const made = KINDS[kind]!(random);
  const graph = graphOf(made);
  const clusters = graph.clusters.map((c) => c.node).filter(() => random() < 0.5);
  const calls = (made.uses ?? [])
    .filter(() => random() < 0.12)
    .slice(0, 12)
    .map(([from, to], i): Use => ({ from, to, name: `call${i % 4}`, call: true }));
  const input: MapInput = {
    graph,
    project: random() < 0.5 ? "demo" : LONG,
    room: ROOM,
    marks: marksFor(random, made.files),
    selected: random() < 0.5 && made.files.length > 0 ? pick(random, made.files) : null,
    open: new Set([...clusters, ...(random() < 0.3 ? ["src/all/"] : [])]),
    run: random() < 0.5 ? { passed: 3, total: 4, at: 1, ok: false } : null,
    others: made.others ?? [],
  };
  return { made, input, calls };
}

/** The same project a little later: some files gone, some new, other marks. */
function laterCase(before: Case, seed: number): Case {
  const random = randomFrom(seed * 31 + 5);
  const files = before.made.files.filter(() => random() > 0.08);
  const added = paths(3, (i) => `new${i % 2}/`, ".tsx");
  const all = [...files, ...added];
  const known = new Set(files);
  const uses = (before.made.uses ?? []).filter(([a, b]) => known.has(a) && known.has(b));
  const more = files.length > 0 ? [[pick(random, files), added[0]!] as const] : [];
  const made = { ...before.made, files: all, uses: [...uses, ...more] };
  return {
    made,
    input: { ...before.input, graph: graphOf(made), marks: marksFor(random, all) },
    calls: before.calls.filter(({ from, to }) => known.has(from) && known.has(to)),
  };
}

const SEEDS = Array.from({ length: 24 }, (_, i) => i + 1);

describe.each(Object.keys(KINDS))("%s", (kind) => {
  it("has nothing on anything else on the level Files", () => {
    for (const seed of SEEDS) {
      const now = caseOf(kind, seed);
      const first = layout(now.input);
      const uses = now.made.uses ?? [];
      const lines = callLines(first, now.calls);
      expect(wrongFiles(first, now.input, uses, lines), `seed ${seed}`).toEqual([]);
      // And after files came and went, with the places of before.
      const later = laterCase(now, seed);
      const input = { ...later.input, kept: first.kept };
      const second = layout(input);
      const wrong = wrongFiles(
        second,
        input,
        later.made.uses ?? [],
        callLines(second, later.calls),
      );
      expect(wrong, `seed ${seed}, later`).toEqual([]);
    }
  });

  it("has nothing on anything else on the level Names", () => {
    for (const seed of SEEDS) {
      const { input, made } = caseOf(kind, seed);
      expect(wrongNames(layoutNames(input), made.files), `seed ${seed}`).toEqual([]);
    }
  });

  it("gives the same map for the same project, whatever the order of its nodes", () => {
    const { input } = caseOf(kind, 3);
    const graph = {
      ...input.graph,
      nodes: [...input.graph.nodes].reverse(),
      edges: [...input.graph.edges].reverse(),
    };
    const places = (drawn: ReturnType<typeof layout>) =>
      drawn.boxes.map(({ id, x, y, w, h }) => `${id} ${x} ${y} ${w} ${h}`).sort();
    expect(places(layout({ ...input, graph }))).toEqual(places(layout(input)));
  });
});

describe("the sheets of changed files", () => {
  const hunk = (random: Random, start: number, names: readonly string[]): DiffHunk => ({
    start,
    end: start + 30,
    lines: Array.from({ length: 1 + Math.floor(random() * 30) }, (_, i) => ({
      type: pick(random, ["ctx", "add", "add", "del"] as const),
      line: start + i,
      text: random() < 0.2 ? `  const x = ${pick(random, names)}(1);` : "  return 1;",
    })),
  });

  it("lie not on each other, and no call runs through one", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const random = randomFrom(seed);
      const names = ["read", "write", "open"];
      const files = Array.from({ length: Math.floor(random() * 25) }, (_, i): SheetFile => ({
        path: `src/dir${i % 4}/file${i}.ts`,
        hunks: Array.from({ length: Math.floor(random() * 4) }, (_, k) =>
          hunk(random, 1 + k * 50, names),
        ),
        change: null,
        mark: null,
      }));
      const uses = Array.from(
        { length: files.length < 2 ? 0 : Math.floor(random() * 20) },
        (): Use => ({
          from: pick(random, files).path,
          to: pick(random, files).path,
          name: pick(random, names),
          call: true,
        }),
      );
      const room = pick(random, [ROOM, { w: 400, h: 300 }, { w: 1800, h: 1000 }]);
      const first = layoutCode({ files, uses, room });
      expect(wrongCode(first), `seed ${seed}`).toEqual([]);
      const wanted = new Set(
        uses.filter((u) => u.from !== u.to).map((u) => `${u.from} ${u.to} ${u.name}`),
      );
      expect(new Set(first.lines.map((l) => `${l.from} ${l.to} ${l.name}`))).toEqual(wanted);
      const later = layoutCode({ files: files.slice(1), uses, room, kept: first.kept });
      expect(wrongCode(later), `seed ${seed}, later`).toEqual([]);
    }
  });
});
