import { beforeEach, describe, expect, it } from "vitest";
import { setLanguage } from "../../l10n/index.ts";
import type { ChangedStep, PlanChanged } from "../../scene/types.ts";
import { endMoved, lineOf, moveOf, whyMoved } from "./news.ts";

const HOUR = new Date(2026, 2, 18, 14).getTime();
const at = (minutes: number) => HOUR + minutes * 60_000;
const step = (kind: ChangedStep["kind"], was: ChangedStep["was"] = { begin: 1, end: 2 } as never) =>
  ({ id: kind, kind, name: kind, why: "", was }) as ChangedStep;
const changed = (change: Partial<PlanChanged>): PlanChanged => ({
  at: at(38),
  added: [],
  dropped: [],
  altered: [],
  percent: { before: 79, after: 75 },
  end: { before: at(53), after: at(56) },
  ...change,
});

beforeEach(() => setLanguage("en"));

describe("what is said of a change of the plan", () => {
  it("names the way the percentage went", () => {
    expect(moveOf({ before: 79, after: 75 })).toBe("fell");
    expect(moveOf({ before: 40, after: 45 })).toBe("rose");
    expect(moveOf({ before: 40, after: 40 })).toBe("same");
  });
  it("gives a reason only where it is true", () => {
    expect(whyMoved(changed({ added: [step("added", null)] }))).toMatch(/because work was added/);
    const rose = { before: 40, after: 45 };
    expect(whyMoved(changed({ dropped: [step("dropped")], percent: rose }))).toMatch(/was removed/);
    // It fell though nothing was added, it rose though nothing was dropped, and it stayed.
    expect(whyMoved(changed({ altered: [step("resized")] }))).toBeNull();
    expect(whyMoved(changed({ added: [step("added", null)], percent: rose }))).toBeNull();
    const same = { before: 40, after: 40 };
    expect(whyMoved(changed({ added: [step("added", null)], percent: same }))).toBeNull();
    expect(whyMoved(changed({ percent: null }))).toBeNull();
    // A step that was done went away, so the done ones are not the same.
    const both = { added: [step("added", null)], dropped: [step("dropped", null)] };
    expect(whyMoved(changed(both))).toBeNull();
  });
  it("compares the ends by the minute", () => {
    expect(endMoved(changed({}))).toBe("The end time moves later, from 14:53 to 14:56.");
    expect(endMoved(changed({ end: { before: at(56), after: at(53) } }))).toMatch(/earlier/);
    expect(endMoved(changed({ end: { before: at(53), after: at(53.4) } }))).toMatch(/stays/);
    expect(endMoved(changed({ end: { before: null, after: at(53) } }))).toBeNull();
  });
});

describe("the line of the percentage", () => {
  const change = (minutes: number, before: number, after: number) => ({
    ...{ at: at(minutes), before, after },
  });
  it("goes from the first change to the value after this one", () => {
    const changes = [change(45, 75, 80), change(38, 79, 75), change(20, 30, 50), change(5, 0, 30)];
    expect(lineOf(changes, at(38), { before: 79, after: 75 })).toEqual([
      [at(5), 0],
      [at(5), 30],
      [at(20), 50],
      [at(38), 79],
      [at(39), 75],
    ]);
  });
  it("is there without what went before", () => {
    expect(lineOf([], at(38), { before: 79, after: 75 })).toHaveLength(2);
  });
});
