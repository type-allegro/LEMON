import { expect, it } from "vitest";
import type { FileMark } from "./calc/types.ts";
import { same, sameFields, steady } from "./same.ts";

const mark = (added: number): FileMark => ({
  ...{ work: null, next: false, check: null, reach: null, later: null },
  change: { status: "modified", added, removed: 0 },
});

it("compares what is in lists and objects", () => {
  expect(same({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toBe(true);
  expect(same({ a: [1, 2] }, { a: [1] })).toBe(false);
  expect(same({ a: 1 }, { a: 1, b: 2 })).toBe(false);
  expect(same({ a: 1 }, { b: 1 })).toBe(false);
  expect(same([], {})).toBe(false);
  expect(same(null, {})).toBe(false);
  expect(same(new Set([1]), new Set([1]))).toBe(false);
  expect(sameFields({ a: 1, b: mark }, { a: 1, b: mark })).toBe(true);
  expect(sameFields({ a: {} }, { a: {} })).toBe(false);
});

it("keeps the marks that say the same", () => {
  const before = new Map([
    ["a", mark(1)],
    ["b", mark(2)],
  ]);
  const after = steady(before, new Map([...before].map(([path]) => [path, mark(1)])));
  expect(after.get("a")).toBe(before.get("a"));
  expect(after.get("b")).toEqual(mark(1));
  const none = steady(before, new Map([...before].map(([path, one]) => [path, { ...one }])));
  expect(none).toBe(before);
  expect(steady(before, new Map([["a", mark(1)]])).size).toBe(1);
  expect(steady(null, before)).toBe(before);
});
