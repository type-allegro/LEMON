import { describe, expect, it } from "vitest";
import {
  bestFirst,
  filesOf,
  findFiles,
  functionsOf,
  marksIn,
  matchOf,
  wordsOf,
  type Named,
} from "./find.ts";

const paths = (files: readonly { path: string }[]) => files.map(({ path }) => path);
const never = () => 0;
const search = (all: readonly string[], text: string, used: (path: string) => number = never) =>
  paths(findFiles(filesOf(all), wordsOf(text), used, 20));

describe("the words", () => {
  it("are told apart by spaces, in small letters, each once", () => {
    expect(wordsOf("  Store  CSV store ")).toEqual(["store", "csv"]);
    expect(wordsOf("   ")).toEqual([]);
  });

  it("find Hangul that was written in parts", () => {
    const [word = ""] = wordsOf("\u1112\u1161\u11ab");
    expect(matchOf({ name: "한 달", about: "" }, [word])).toBe(1);
  });
});

describe("how the words match", () => {
  const match = (name: string, text: string, about = "") =>
    matchOf({ name, about } satisfies Named, wordsOf(text));

  it("is best for the whole name, then its beginning, a word in it, a part, and what is about it", () => {
    const order = [
      match("store", "store"),
      match("store.mjs", "store"),
      match("read-store.mjs", "store"),
      match("restore.mjs", "store"),
      match("index.mjs", "store", "src/store"),
    ];
    expect(order).toEqual([0, 1, 2, 3, 4]);
  });

  it("takes the name without its ending for the whole name only in what was typed so", () => {
    expect(match("store.mjs", "store.mjs")).toBe(0);
  });

  it("knows the words of a name in camel case", () => {
    expect(match("readMonth()", "month")).toBe(2);
    expect(match("readmonth()", "month")).toBe(3);
  });

  it("needs every word, and is as good as the worst of them", () => {
    expect(match("store.mjs", "store io", "src/io")).toBe(4);
    expect(match("store.mjs", "store csv", "src/io")).toBeNull();
  });

  it("reads a path that was typed or pasted", () => {
    expect(match("store.mjs", "io/store", "src/io")).toBe(4);
    expect(match("store.mjs", "src/io/store.mjs", "src/io")).toBe(4);
    expect(match("store.mjs", "src\\io\\store.mjs", "src/io")).toBe(4);
  });
});

describe("files", () => {
  const ALL = [
    "src/io/store.mjs",
    "src/restore.mjs",
    "store/index.mjs",
    "test/store.test.mjs",
    "README.md",
  ];

  it("are sorted by how the words match", () => {
    expect(search(ALL, "store")).toEqual([
      "src/io/store.mjs",
      "test/store.test.mjs",
      "src/restore.mjs",
      "store/index.mjs",
    ]);
  });

  it("are sorted by when they were used where they match alike", () => {
    const used = (path: string) => (path === "test/store.test.mjs" ? 5 : 0);
    expect(search(ALL, "store", used).slice(0, 2)).toEqual([
      "test/store.test.mjs",
      "src/io/store.mjs",
    ]);
  });

  it("do not go before a better match because they were used", () => {
    const used = (path: string) => (path === "src/restore.mjs" ? 5 : 0);
    expect(search(ALL, "store", used)[0]).toBe("src/io/store.mjs");
  });

  it("are those that were used last without a word", () => {
    const used = (path: string) => ({ "README.md": 2, "src/restore.mjs": 7 })[path] ?? 0;
    expect(search(ALL, "", used)).toEqual(["src/restore.mjs", "README.md"]);
  });

  it("are no more than asked for", () => {
    expect(findFiles(filesOf(ALL), wordsOf("s"), never, 2)).toHaveLength(2);
  });

  it("are found in a project of ten thousand well below the time of a frame or two", () => {
    const many = Array.from({ length: 10_000 }, (_, i) => `src/part${i % 90}/file${i}.ts`);
    const all = filesOf(many);
    const began = performance.now();
    for (const text of ["f", "fi", "fil", "file", "file9", "file99", "part8 file"])
      findFiles(all, wordsOf(text), never, 8);
    expect((performance.now() - began) / 7).toBeLessThan(50);
  });
});

describe("functions", () => {
  const found = [
    { path: "src/restore.mjs", symbol: "storeAll", line: 9 },
    { path: "src/a.mjs", symbol: "restore", line: 4 },
    { path: "src/io/store.mjs", symbol: "readMonth", line: 12 },
    { path: "src/io/store.mjs", symbol: "append", line: 30 },
  ].map((one) => ({ ...one, node: "" }));
  const names = (text: string, used = never as (key: string) => number) =>
    functionsOf([...found, { node: "", path: "src/io/store.mjs", symbol: null, line: null }], {
      words: wordsOf(text),
      used,
      most: 9,
    }).map(({ symbol }) => symbol);

  it("with the word in their own name come first, then those of its files by their lines", () => {
    expect(names("store")).toEqual(["storeAll", "restore", "readMonth", "append"]);
  });

  it("of a file keep the order of their lines, whichever was used", () => {
    const used = (key: string) => (key === "src/io/store.mjs#append" ? 9 : 0);
    expect(names("store", used).slice(2)).toEqual(["readMonth", "append"]);
  });

  it("of an older answer are left out when they do not have the newer word", () => {
    expect(names("stores")).toEqual([]);
    expect(names("storea")).toEqual(["storeAll"]);
  });
});

describe("the order of the groups", () => {
  it("is the one of the drafts while they match alike", () => {
    expect(bestFirst([{ best: 1 }, { best: 1 }, { best: 1 }])).toEqual([
      { best: 1 },
      { best: 1 },
      { best: 1 },
    ]);
  });

  it("begins with the only one that has the whole name", () => {
    const groups = [
      { id: "files", best: 2 },
      { id: "tasks", best: 4 },
      { id: "commands", best: 0 },
    ];
    expect(bestFirst(groups).map(({ id }) => id)).toEqual(["commands", "files", "tasks"]);
  });
});

describe("the marked letters", () => {
  it("are every place of every word, joined where they touch", () => {
    expect(marksIn("store.test.mjs", wordsOf("store test"))).toEqual([
      [0, 5],
      [6, 10],
    ]);
    expect(marksIn("aaa", wordsOf("aa a"))).toEqual([[0, 3]]);
    expect(marksIn("README.md", wordsOf("store"))).toEqual([]);
  });

  it("stand right behind letters that are longer in small letters", () => {
    // The small form of this letter has two characters.
    expect(marksIn("\u0130store", wordsOf("store"))).toEqual([[1, 6]]);
  });
});
