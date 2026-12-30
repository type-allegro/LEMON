import { describe, expect, test } from "vitest";
import type { AppRequest } from "../../shared/app.ts";
import type { Plan, PlanStep } from "../../shared/plan.ts";
import { numbersOf, stackOf, stepsBehind } from "./order.ts";

const request = (id: string, at: number, change: Partial<AppRequest> = {}) =>
  ({ id, at, project: "here", state: "open", ...change }) as AppRequest;

describe("which requests have a card", () => {
  const stack = (all: AppRequest[], chosen: string | null = null, later: string[] = []) => {
    const { cards, rows } = stackOf(all, "here", chosen, new Set(later));
    return [cards, rows].map((some) => some.map(({ id }) => id));
  };

  test("are all that wait in the project on screen, from the oldest", () => {
    const all = [request("c", 30), request("a", 10), request("b", 20)];
    expect(stack(all)).toEqual([["a", "b", "c"], []]);
    // One that was opened keeps its place.
    expect(stack(all, "c")).toEqual([["a", "b", "c"], []]);
  });

  test("are not those of a terminal, or that ended", () => {
    const all = [
      request("terminal", 10, { where: "terminal" }),
      request("ended", 20, { state: "ended" }),
      request("a", 30),
    ];
    expect(stack(all)).toEqual([["a"], ["terminal", "ended"]]);
  });

  test("those of another project have neither, also when one of them was opened", () => {
    const all = [request("there", 5, { project: "there" }), request("a", 30)];
    expect(stack(all, "there")).toEqual([["a"], []]);
  });

  test("a result that was put off has a line until it is opened again", () => {
    const all = [request("a", 10), request("b", 20)];
    expect(stack(all, null, ["a"])).toEqual([["b"], ["a"]]);
    expect(stack(all, "a", ["a"])).toEqual([["a", "b"], []]);
  });

  test("are those of every project while none is on screen", () => {
    const all = [request("a", 10), request("there", 5, { project: "there" })];
    expect(stackOf(all, null, null, new Set()).cards.map(({ id }) => id)).toEqual(["there", "a"]);
  });
});

describe("the numbers of the requests", () => {
  test("go by age, whatever the order they come in", () => {
    const numbers = numbersOf([request("c", 30), request("a", 10), request("b", 20)], "here");
    expect([...numbers]).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
  });

  test("begin at 1 again when one was answered", () => {
    const all = [request("a", 10, { state: "ended" }), request("b", 20), request("c", 30)];
    expect([...numbersOf(all, "here")]).toEqual([
      ["b", 1],
      ["c", 2],
    ]);
  });

  test("are those of the project on screen", () => {
    const all = [request("a", 10, { project: "there" }), request("b", 20)];
    expect([...numbersOf(all, "here")]).toEqual([["b", 1]]);
    expect(numbersOf(all, null).size).toBe(0);
  });
});

describe("the steps that wait for an answer", () => {
  const step = (id: string, after: string[], state: PlanStep["state"] = "todo") =>
    ({ id, after, state }) as PlanStep;
  const plan = {
    steps: [
      step("a", [], "doing"),
      step("b", ["a"]),
      step("e", ["d"]),
      step("c", ["b"]),
      step("d", ["c", "x"]),
      step("x", []),
      step("f", ["a"], "done"),
      step("g", ["f"]),
    ],
  } as unknown as Plan;
  const behind = (id: string | null, goesOn?: true) =>
    stepsBehind(plan, { step: id, goesOn }).map((one) => one.id);

  test("are all that come after its step, in the order of the plan", () => {
    expect(behind("a")).toEqual(["b", "e", "c", "d"]);
    expect(behind("c")).toEqual(["e", "d"]);
    expect(behind("e")).toEqual([]);
  });

  test("are none where the agent goes on, or where no step is known", () => {
    expect(behind("a", true)).toEqual([]);
    expect(behind(null)).toEqual([]);
    expect(stepsBehind(null, { step: "a" })).toEqual([]);
  });
});
