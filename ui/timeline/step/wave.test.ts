import { expect, it } from "vitest";
import type { Part } from "../../scene/clips.ts";
import { heightAt, waveOf } from "./wave.ts";

const part = (more: Partial<Part>): Part => ({
  ...{ kind: "edit", from: 0, to: 100, ok: null, edits: [], lines: 0, ...more },
});
const count = (d: string) => d.split("M").length - 1;

it("draws each kind of work with a mark of its own", () => {
  const of = (kind: Part["kind"]) => waveOf(part({ kind }), 100, 84, 64, 0)!;
  expect(count(of("read").d)).toBe(12);
  expect(count(of("plan").d)).toBe(7);
  expect(count(of("check").d)).toBe(14);
  expect(count(of("run").d)).toBe(21);
  expect(
    new Set(["read", "plan", "check", "run"].map((kind) => of(kind as Part["kind"]).d)).size,
  ).toBe(4);
  // Too narrow for a mark.
  expect(waveOf(part({ kind: "plan" }), 100, 5, 64, 0)).toBeNull();
});

it("makes the bars of an edit as high as the lines it changed", () => {
  const edits = [
    { at: 0, lines: 1 },
    { at: 50, lines: 16 },
  ];
  const high = (time: number) => heightAt({ edits, from: 0 }, 100, time, 16);
  expect(high(75)).toBeCloseTo(1);
  expect(high(25)).toBeCloseTo(0.25);
  // Between the two it falls, so that they are seen as two.
  expect(high(51)).toBeLessThan(high(75) / 2 + 0.01);
  // Nobody said how many lines: the least height.
  expect(heightAt({ edits: [], from: 0 }, 100, 50, 16)).toBe(0);
});
