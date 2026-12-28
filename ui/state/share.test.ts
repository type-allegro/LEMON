import { describe, expect, it } from "vitest";
import { share } from "./share.ts";
import { plan, step } from "./testing.ts";

describe("sharing with the answer before", () => {
  it("gives the old value back when nothing in it changed", () => {
    const before = plan("p", [step("a"), step("b")]);
    expect(share(before, structuredClone(before))).toBe(before);
  });

  it("keeps every step but the one that changed", () => {
    const before = plan("p", [step("a"), step("b"), step("c")]);
    const next = structuredClone(before);
    Object.assign(next.steps[1] as object, { state: "doing", now: "Reading" });
    const after = share(before, next);
    expect(after).not.toBe(before);
    expect(after).toEqual(next);
    expect(after.steps[0]).toBe(before.steps[0]);
    expect(after.steps[1]).not.toBe(before.steps[1]);
    expect(after.steps[2]).toBe(before.steps[2]);
    expect(after.features).toBe(before.features);
  });

  it("finds the things of a list by their ID when one is put before them", () => {
    const before = [step("a"), step("b")];
    const after = share(before, structuredClone([step("new"), step("a"), step("b")]));
    expect(after.map((s) => s.id)).toEqual(["new", "a", "b"]);
    expect(after[1]).toBe(before[0]);
    expect(after[2]).toBe(before[1]);
  });

  it("sees a list that only changed its order, or lost its end", () => {
    const before = [step("a"), step("b")];
    expect(share(before, structuredClone([before[1], before[0]])).map((s) => s?.id)).toEqual([
      "b",
      "a",
    ]);
    expect(share(before, structuredClone([before[0]]))).toHaveLength(1);
  });

  it("does not take a missing field for an empty one", () => {
    expect(share<object>({ a: undefined }, { b: 1 })).toEqual({ b: 1 });
    expect(share<unknown>(null, { a: 1 })).toEqual({ a: 1 });
    expect(share<unknown>([1], { 0: 1 })).toEqual({ 0: 1 });
    expect(share<unknown>({ a: 1 }, null)).toBe(null);
  });
});
