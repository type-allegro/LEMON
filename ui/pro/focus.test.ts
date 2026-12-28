// What is marked everywhere at once: what the person selected, else what the open request is about.
import { expect, it } from "vitest";
import type { AppRequest } from "../../shared/app.ts";
import { focusOf, type FocusInput } from "./focus.ts";
import { build } from "./timeline/calc/index.ts";
import { made, madeCall, madePlan, madeStep, MINUTE, NOON } from "./timeline/calc/madeEvents.ts";

const CLAUDE = "claude-code/a";
const CODEX = "codex/b";
const events = [
  made(1, "message", NOON, { prompt: 1 }),
  made(2, "edit", NOON + MINUTE, { files: ["dates.ts"], step: "dates" }),
  made(3, "check", NOON + 2 * MINUTE, { step: "dates" }),
  made(4, "edit", NOON + 3 * MINUTE, {
    call: CODEX,
    actor: "codex",
    files: ["csv.ts", "x.ts"],
    prompt: 4,
  }),
];
const model = build(events, madePlan([madeStep("dates")]), [madeCall(CLAUDE), madeCall(CODEX)]);
const focus = (more: Partial<FocusInput>) =>
  focusOf({ selected: null, request: null, model, at: null, ...more });
const request = (more: Partial<AppRequest>) =>
  ({ call: null, step: null, detail: { kind: "plan" }, ...more }) as AppRequest;

it("nothing, when nothing is selected and nothing waits", () => {
  expect(focus({})).toEqual({ path: null, task: null });
});

it("a file, a task at its last file, and an event with its file and its track", () => {
  expect(focus({ selected: { kind: "file", path: "a.ts" } })).toEqual({ path: "a.ts", task: null });
  const dates = { path: "dates.ts", task: "step:dates" };
  expect(focus({ selected: { kind: "task", key: "step:dates" } })).toEqual(dates);
  expect(focus({ selected: { kind: "task", key: "step:dates", path: "b.ts" } })).toEqual({
    path: "b.ts",
    task: "step:dates",
  });
  expect(focus({ selected: { kind: "event", id: 2 } })).toEqual(dates);
  expect(focus({ selected: { kind: "event", id: 99 } })).toEqual({ path: null, task: null });
});

it("the file its conversation is at, else the first file the request would change", () => {
  const at = focus({ request: request({ call: CLAUDE, step: "dates" }) });
  expect(at).toEqual({ path: "dates.ts", task: "step:dates" });
  const files = [{ path: "new.ts", added: 1, removed: 0, reason: null }];
  const detail = { kind: "apply", run: "run-1", files } as unknown as AppRequest["detail"];
  const apply = request({ detail });
  expect(focus({ request: apply })).toEqual({ path: "new.ts", task: null });
  const conflict = request({ detail: { kind: "conflict", path: "c.ts" } as AppRequest["detail"] });
  expect(focus({ request: conflict }).path).toBe("c.ts");
});

it("a result marks the work it came from, whichever step its agent was on last", () => {
  const own = { call: CODEX, actor: "codex", prompt: 4 } as const;
  const more = [
    ...events,
    made(5, "edit", NOON + 4 * MINUTE, { ...own, step: "dates" }),
    made(6, "check", NOON + 5 * MINUTE, { ...own, step: "tests" }),
  ];
  const plan = madePlan([madeStep("dates"), madeStep("tests")]);
  const calls = [madeCall(CLAUDE), { ...madeCall(CODEX), run: "run-1" }];
  const detail = { kind: "apply", run: "run-1", files: [] } as unknown as AppRequest["detail"];
  const task = (count: number) =>
    focus({
      request: request({ step: "tests", detail }),
      model: build(more.slice(0, count), plan, calls),
    }).task;
  expect(task(6)).toBe("prompt:4");
  expect(task(5)).toBe("step:dates");
});

it("a request without a step marks the track of what its conversation did last", () => {
  const { path, task } = focus({ request: request({ call: CODEX, step: "gone" }) });
  expect(path).toBe("csv.ts");
  expect(task).toMatch(/^(prompt|call):/);
});

it("what the person selected goes before the request, and an earlier time shows no request", () => {
  const open = request({ call: CLAUDE, step: "dates" });
  expect(focus({ request: open, selected: { kind: "file", path: "a.ts" } }).path).toBe("a.ts");
  expect(focus({ request: open, at: NOON })).toEqual({ path: null, task: null });
});
