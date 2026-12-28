import { describe, expect, it } from "vitest";
import { fileWords, findCommands, type Command } from "./commands.ts";
import { wordsOf } from "./find.ts";

const command = (id: string, text: string, more: Partial<Command> = {}): Command => ({
  ...{ id, text, icon: "plus", run: () => {} },
  ...more,
});
const COMMANDS = [
  command("reach", "Show reach of", { file: "store.mjs", main: true }),
  command("history", "Change history", { file: "store.mjs" }),
  command("copy", "Copy path", { file: "store.mjs" }),
  command("newTask", "New task", { main: true }),
  command("settings", "Settings"),
];
const never = () => 0;
const find = (text: string, used = never as (id: string) => number) =>
  findCommands(COMMANDS, { words: wordsOf(text), used, most: 9 }).map(({ id }) => id);

describe("commands", () => {
  it("are found by their words", () => {
    expect(find("sett")).toEqual(["settings"]);
    expect(find("path")).toEqual(["copy"]);
  });

  it("of a file are found by its name too, only the main ones by that alone", () => {
    expect(find("store")).toEqual(["reach"]);
    expect(find("store history")).toEqual(["history"]);
  });

  it("are sorted by when they were used where they match alike", () => {
    const used = (id: string) => (id === "copy" ? 3 : 0);
    expect(find("h", used)).toEqual(["history", "copy", "reach"]);
    expect(find("c", (id) => (id === "copy" ? 3 : 0))[0]).toBe("copy");
  });

  it("are those that were used last without a word, else the main ones of no file", () => {
    expect(find("", (id) => ({ settings: 2, copy: 5 })[id] ?? 0)).toEqual(["copy", "settings"]);
    expect(find("")).toEqual(["newTask"]);
  });
});

describe("the words that name a file", () => {
  it("are those no command of a file has", () => {
    const texts = COMMANDS.map(({ text }) => text);
    expect(fileWords(wordsOf("history store"), texts)).toEqual(["store"]);
    expect(fileWords(wordsOf("history"), texts)).toEqual([]);
  });
});
