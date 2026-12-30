import { describe, expect, it } from "vitest";
import type { Call } from "../../../shared/app.ts";
import { call } from "../../state/testing.ts";
import { PANEL_ROOM } from "../measures.ts";
import { barAt } from "./place.ts";
import { whomOf } from "./whom.ts";

describe("whom the canvas names", () => {
  const ended = (id: string, at: number, change: Partial<Call> = {}) =>
    call(id, { state: "ended", ended: { at, how: "closed" }, ...change });
  const ids = (calls: readonly Call[], chosen: string | null = null) => {
    const { call: one, others } = whomOf(calls, chosen);
    return [one?.id ?? null, others.map(({ id }) => id)];
  };

  it("is the one the canvas follows, until the person chose another one", () => {
    const calls = [call("b", { called: 2 }), call("a", { called: 1 }), ended("c", 9)];
    expect(ids(calls)).toEqual(["a", ["a", "b"]]);
    expect(ids(calls, "b")).toEqual(["b", ["a", "b"]]);
    // One that is gone is no choice any more.
    expect(ids(calls, "z")).toEqual(["a", ["a", "b"]]);
  });

  it("stays where it was chosen when that conversation ends, beside those that live", () => {
    expect(ids([call("a", { called: 1 }), ended("b", 9, { called: 2 })], "b")).toEqual([
      "b",
      ["a", "b"],
    ]);
    expect(ids([ended("a", 1), ended("b", 9)])).toEqual(["b", ["b"]]);
  });

  it("is the newest work where all of it was started in the app", () => {
    const app = (id: string, called: number) => call(id, { origin: "app", called });
    expect(ids([app("a", 1), app("b", 2)])).toEqual(["b", ["a", "b"]]);
    expect(ids([app("a", 1), ended("b", 9, { origin: "app", called: 2 })])).toEqual(["a", ["a"]]);
    expect(ids([])).toEqual([null, []]);
  });
});

describe("where the message bar stands", () => {
  it("begins where the pill does, and stays clear of the panel", () => {
    expect(barAt(1600, 424)).toEqual({ left: 424, width: 560 });
    for (let width = 720; width <= 2000; width += 10)
      for (const pill of [36, 270, 300, 424]) {
        const at = barAt(width, pill);
        const end = at.left + at.width;
        expect(end).toBeLessThanOrEqual(width - PANEL_ROOM);
        expect(at.width).toBeLessThanOrEqual(560);
        expect(at.width).toBeGreaterThanOrEqual(340);
        // It covers the whole pill of the zoom, or nothing of it.
        expect(at.left === 36 || at.left >= 300).toBe(true);
      }
  });
});
