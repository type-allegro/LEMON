import { expect, it } from "vitest";
import { call, plan, step } from "../state/testing.ts";
import { trackOfRun } from "./copy.ts";
import { happened } from "./data/testing.ts";
import type { Timeline } from "./timeline/calc/index.ts";

const model = (events: Timeline["events"]): Timeline =>
  ({
    events,
    calls: [call("mine"), call("copy", { run: "run-1" }), call("again", { run: "run-1" })],
    plan: plan("p", [step("dates")]),
  }) as unknown as Timeline;

it("the changes of a copy are shown on the step its agents worked on, or on the work (12.5)", () => {
  const events = [
    happened(1, "edit", 1, { call: "copy", prompt: 9 }),
    happened(2, "edit", 2, { call: "again", prompt: 9, step: "dates" }),
    happened(3, "message", 3, { call: "copy", prompt: 9 }),
    happened(4, "edit", 4, { call: "mine", prompt: 7, step: "other" }),
  ];
  expect(trackOfRun(model(events), "run-1")).toBe("step:dates");
  expect(trackOfRun(model(events.slice(0, 1)), "run-1")).toBe("prompt:9");
  // A second step, also one the plan has no longer.
  const more = [...events, happened(5, "check", 5, { call: "copy", prompt: 9, step: "gone" })];
  expect(trackOfRun(model(more), "run-1")).toBe("prompt:9");
  // One they took up before the first event that was read is known from the plan.
  const steps = [step("dates"), step("rows", { owners: ["again"] })];
  expect(trackOfRun({ ...model(events), plan: plan("p", steps) }, "run-1")).toBe("prompt:9");
});

it("work of which nothing was recorded has no track", () => {
  const events = [happened(1, "edit", 1, { call: "mine", prompt: 7 }), happened(2, "edit", 2)];
  expect(trackOfRun(model(events), "run-1")).toBe(null);
  expect(trackOfRun(model([]), "run-1")).toBe(null);
});
