import { describe, expect, it } from "vitest";
import { build } from "../../timeline/calc/index.ts";
import { made, madeCall, MINUTE, NOON } from "../../timeline/calc/madeEvents.ts";
import { wordsOf } from "./find.ts";
import { findTasks, usesOf, type NamedTask } from "./tasks.ts";

const at = (minutes: number) => NOON + minutes * MINUTE;
const model = build(
  [
    made(1, "prompt", at(0), { prompt: null }),
    made(2, "read", at(1), { files: ["src/a.ts"] }),
    made(3, "edit", at(2), { files: ["src/io/store.ts"] }),
    made(4, "edit", at(5), { files: ["src/io/store.ts", "src/b.ts"] }),
    made(5, "prompt", at(6), { prompt: null, call: "codex/b", actor: "codex" }),
    made(6, "edit", at(8), {
      ...{ prompt: 5, call: "codex/b", actor: "codex", files: ["test/store.test.ts"] },
    }),
  ],
  null,
  [madeCall("claude-code/a"), madeCall("codex/b")],
);
const NAMES: NamedTask[] = [
  { key: "prompt:1", name: "Write a budget", who: ["claude-code"] },
  { key: "prompt:5", name: "Test the store", who: ["codex"] },
];
const never = () => 0;
const find = (text: string, used = never as (key: string) => number, uses = usesOf(model, null)) =>
  findTasks(NAMES, uses, { words: wordsOf(text), used, most: 9 });

describe("when things were used", () => {
  it("is the time of the last event of a file and of a task", () => {
    const { files, tasks } = usesOf(model, null);
    expect(files.get("src/a.ts")).toBe(at(1));
    expect(files.get("src/io/store.ts")).toBe(at(5));
    expect(tasks.get("prompt:5")?.last).toBe(at(8));
  });

  it("knows nothing of what came after an earlier time", () => {
    const { files, tasks } = usesOf(model, at(3));
    expect(files.get("src/io/store.ts")).toBe(at(2));
    expect(files.has("src/b.ts")).toBe(false);
    expect([...tasks.keys()]).toEqual(["prompt:1"]);
  });

  it("tells reading from changing", () => {
    const { tasks } = usesOf(model, null);
    expect([...(tasks.get("prompt:1")?.changed ?? [])]).toEqual([
      ["src/io/store.ts", at(5)],
      ["src/b.ts", at(5)],
    ]);
  });
});

describe("tasks", () => {
  it("are found by their names, then by the files they changed", () => {
    expect(find("store").map(({ key, match, file }) => [key, match, file])).toEqual([
      ["prompt:5", 2, { name: "store.test.ts", at: at(8) }],
      ["prompt:1", 4, { name: "store.ts", at: at(5) }],
    ]);
  });

  it("show no file when none of theirs has the words", () => {
    expect(find("budget")).toMatchObject([{ key: "prompt:1", match: 2, file: null }]);
  });

  it("are found by a word of the name and one of a file together", () => {
    expect(find("budget store")).toMatchObject([
      { key: "prompt:1", match: 4, file: { name: "store.ts" } },
    ]);
  });

  it("show the path when only the folder has the word", () => {
    expect(find("io")).toMatchObject([{ key: "prompt:1", file: { name: "src/io/store.ts" } }]);
  });

  it("do not match a file they only read", () => {
    expect(find("a.ts")).toEqual([]);
  });

  it("are those that were used last without a word", () => {
    expect(find("").map(({ key }) => key)).toEqual(["prompt:5", "prompt:1"]);
    const used = (key: string) => (key === "prompt:1" ? at(60) : 0);
    expect(find("", used).map(({ key }) => key)).toEqual(["prompt:1", "prompt:5"]);
  });

  it("that began later are not there at an earlier time", () => {
    expect(find("test", never, usesOf(model, at(3)))).toEqual([]);
  });
});
