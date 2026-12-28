import { describe, expect, it } from "vitest";
import { licensesOf, search } from "./licenses.ts";

const RULE = "=".repeat(78);
const TEXT = [
  "THIRD-PARTY NOTICES",
  "",
  "LEMON contains the third-party programs named here.",
  "",
  "Part 1. npm packages that are part of the app",
  "",
  RULE,
  "[npm] @radix-ui/react-dialog 1.3.4",
  "License: MIT",
  "",
  "--- LICENSE ---",
  "MIT License",
  "",
  "License: this line is part of the text",
  "",
  RULE,
  "[npm] zustand 5.1.0",
  "License: MIT",
  "",
  "No licence file ships with zustand 5.1.0; its licence is MIT.",
  "",
  "",
  "Part 2. Rust crates that are linked into lemonade-host",
  "",
  RULE,
  "[crate] aho-corasick 1.1.3",
  "License: Unlicense OR MIT",
  "",
  "--- COPYING ---",
  "dual-licensed",
  "",
  "",
  "Part 3. Electron and Chromium",
  "",
  RULE,
  "Electron and Chromium",
  "",
  "This package also holds Electron.",
  "",
].join("\n");

describe("the text of the licenses", () => {
  const all = licensesOf(TEXT);

  it("is read as one entry for each program, with its own text", () => {
    expect(all.map(({ name, version, license }) => [name, version, license])).toEqual([
      ["@radix-ui/react-dialog", "1.3.4", "MIT"],
      ["zustand", "5.1.0", "MIT"],
      ["aho-corasick", "1.1.3", "Unlicense OR MIT"],
      ["Electron and Chromium", "", ""],
    ]);
    expect(all[0]?.text).toBe(
      "--- LICENSE ---\nMIT License\n\nLicense: this line is part of the text",
    );
    expect(all[3]?.text).toBe("This package also holds Electron.");
  });

  it("does not give the heading of the next part to the last program of a part", () => {
    expect(all[1]?.text).toBe("No licence file ships with zustand 5.1.0; its licence is MIT.");
    expect(all[2]?.text).toBe("--- COPYING ---\ndual-licensed");
  });

  it("is found by a name or a license, in any letter case", () => {
    const found = (words: string) => search(all, words).map(({ name }) => name);
    expect(found("RADIX")).toEqual(["@radix-ui/react-dialog"]);
    expect(found(" unlicense ")).toEqual(["aho-corasick"]);
    expect(found("zustand 5")).toEqual(["zustand"]);
    expect(found("")).toHaveLength(4);
    expect(found("nothing like it")).toEqual([]);
  });

  it("is shown whole when it has another form", () => {
    expect(licensesOf("Some other text.\n")).toEqual([
      { id: "0", name: "LEMON", version: "", license: "", text: "Some other text." },
    ]);
    expect(licensesOf("  \n")).toEqual([]);
  });
});
