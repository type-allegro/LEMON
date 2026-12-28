import { expect, it } from "vitest";
import type { Plan } from "../../../shared/plan.ts";
import { earlierOf } from "./older.ts";

const plan = (id: string, state: Plan["state"], updated: number, number = 1) =>
  ({ id, state, updated, number }) as Plan;

it("has what was replaced or finished besides the current plan, the newest first", () => {
  const plans = [
    plan("now", "done", 9),
    plan("old", "replaced", 3),
    plan("asked", "proposed", 8),
    plan("older", "done", 5, 1),
    plan("same", "done", 5, 2),
    plan("going", "active", 7),
  ];
  expect(earlierOf(plans, "now").map(({ id }) => id)).toEqual(["same", "older", "old"]);
  expect(earlierOf([plan("now", "active", 1)], "now")).toEqual([]);
});
