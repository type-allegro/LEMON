import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixtureStates } from "./testing";

/** No behavior may branch on names, IDs or counts from samples. Product code never names fixture data. */
describe("product code", () => {
  const dir = import.meta.dirname;
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(ts|tsx|css)$/.test(f))
    .filter((f) => !/\.test\./.test(f) && !/(^|[\/])testing\.ts$/.test(f));

  // Vocabulary that happens to equal an ID in a sample: node kinds, template names and one plain word.
  const vocabulary = new Set([
    "source",
    "resolver",
    "gallery",
    "check",
    "feature",
    "blank",
    "frame-lab",
    "inventory",
    // An ordinary English word that the remote hosts texts need ("pair again", "lemon-host pair add").
    "pair",
  ]);
  const strings = new Set<string>();
  for (const state of Object.values(fixtureStates)) {
    const b = state.blueprint;
    for (const value of [
      b.id,
      b.name,
      ...b.nodes.flatMap((n) => [n.id, n.title]),
      ...b.edges.map((e) => e.id),
      ...b.records.map((r) => r.id),
      ...b.cases.flatMap((c) => [c.id, c.title]),
      ...b.items.map((i) => i.id),
      ...state.evaluation.checks.flatMap((c) => [c.id, c.title]),
    ])
      if (value.length >= 2 && !vocabulary.has(value)) strings.add(value);
  }

  it("scans real files", () => {
    expect(files.length).toBeGreaterThan(8);
    expect(strings.size).toBeGreaterThan(20);
  });

  it("contains none of the fixtures' IDs or titles", () => {
    const word = /[A-Za-z0-9_-]/;
    const named = (text: string, value: string) => {
      for (let at = text.indexOf(value); at >= 0; at = text.indexOf(value, at + 1)) {
        const before = text[at - 1] ?? "";
        const after = text[at + value.length] ?? "";
        if (!word.test(before) && !word.test(after)) return true;
      }
      return false;
    };
    const hits: string[] = [];
    for (const file of files) {
      const text = readFileSync(join(dir, file), "utf8");
      for (const value of strings) if (named(text, value)) hits.push(`${file}: ${value}`);
    }
    expect(hits).toEqual([]);
  });
});
