// Every event of the project once: the newest first, then the news, older ones when they are needed.
import { afterEach, expect, it } from "vitest";
import { dayStart } from "../timeline/calc/index.ts";
import { MINUTE, NOON } from "../timeline/calc/madeEvents.ts";
import { call, plan, project, settle, step } from "../../state/testing.ts";
import { useView } from "../../state/view.ts";
import { showAt } from "../state.ts";
import { readAgain, readBack, startRecorded, useRecorded } from "./recorded.ts";
import { happened, NOW, openWindow, page, type Window } from "./testing.ts";

let shown: Window;
afterEach(() => shown.stop());
const recorded = () => useRecorded.getState();
const ids = () => recorded().model.events.map(({ id }) => id);
const params = () => shown.asked("app.events").map((asked) => asked.params);

it("asks for the newest events first, and older ones back to the start of the day", async () => {
  shown = await openWindow();
  expect(params()).toEqual([{ project: "one", limit: 1000 }]);
  expect(recorded().state).toBe("loading");
  await shown.answer(
    "app.events",
    page(5, [happened(7, "read", 60), happened(8, "edit", 61)], true),
  );
  expect(ids()).toEqual([7, 8]);
  expect(recorded()).toMatchObject({ state: "ready", from: NOON + 60 * MINUTE, reading: true });
  // The day began before the oldest one that is here.
  expect(params()[1]).toEqual({ project: "one", before: 7, limit: 5000 });
  await shown.answer("app.events", page(5, [happened(3, "read", -800)], true));
  expect(ids()).toEqual([3, 7, 8]);
  expect(recorded().reading).toBe(false);
  expect(params()).toHaveLength(2);
});

it("asks for news once, only after what it has, and not more often than ten times a second", async () => {
  shown = await openWindow();
  await shown.answer("app.events", page(5, [happened(1, "read", 100)]));
  await shown.news(6);
  await shown.news(7);
  expect(params().slice(1)).toEqual([{ project: "one", after: 5, limit: 5000 }]);
  await shown.answer("app.events", page(6, [happened(2, "edit", 101)]));
  expect(params()).toHaveLength(2);
  await shown.wait(100);
  expect(params()[2]).toEqual({ project: "one", after: 6, limit: 5000 });
  await shown.answer("app.events", page(7, []));
  await shown.wait(1000);
  expect(params()).toHaveLength(3);
  expect(ids()).toEqual([1, 2]);
});

it("an event that changed takes its place", async () => {
  shown = await openWindow();
  await shown.answer("app.events", page(5, [happened(1, "check", 100, { until: null })]));
  await shown.news(6);
  const ended = happened(1, "check", 100, { until: NOON + 101 * MINUTE, ok: true });
  await shown.answer("app.events", page(6, [ended]));
  expect(recorded().model.events).toEqual([ended]);
  expect(recorded().checked).toBe(1);
});

it("counts what makes others ask again: changes, ended checks and decisions", async () => {
  shown = await openWindow();
  await shown.answer("app.events", page(5, [happened(1, "read", 100)]));
  expect(recorded()).toMatchObject({ changed: 0, checked: 0, decided: 0 });
  await shown.news(6);
  const more = [happened(2, "commit", 101), happened(3, "check", 101, { until: null })];
  await shown.answer("app.events", page(6, [...more, happened(4, "decision", 101)]));
  expect(recorded()).toMatchObject({ changed: 1, checked: 0, decided: 1 });
});

it("reads the whole day of an earlier time, and as far back as a scroll went", async () => {
  shown = await openWindow();
  await shown.answer("app.events", page(5, [happened(9, "read", -800)], true));
  expect(params()).toHaveLength(1);
  const before = NOON - 3 * 24 * 60 * MINUTE;
  showAt(before);
  await settle();
  expect(params()[1]).toEqual({ project: "one", before: 9, limit: 5000 });
  await shown.answer("app.events", page(5, [happened(5, "read", -2 * 24 * 60)], true));
  await shown.answer("app.events", page(5, [happened(2, "read", -4 * 24 * 60)], true));
  expect(recorded().from).toBeLessThan(dayStart(before));
  readBack(NOON - 9 * 24 * 60 * MINUTE);
  await shown.answer("app.events", page(5, [happened(1, "read", -5 * 24 * 60)], false));
  expect(recorded().from).toBeNull();
  expect(ids()).toEqual([1, 2, 5, 9]);
});

it("the tracks follow the plan and the conversations without a question", async () => {
  const [claude, codex] = [call("claude-code/a"), call("codex/b")];
  shown = await openWindow(["recorded"], { calls: [claude] });
  await shown.answer("app.events", page(5, [happened(1, "read", 100)]));
  await shown.news(6, { calls: [claude, codex], plan: plan("p", [step("a")]) });
  expect(recorded().model.calls).toEqual([claude, codex]);
  expect(recorded().model.plan?.steps).toHaveLength(1);
});

it("begins anew when a conversation is forgotten or has another name", async () => {
  shown = await openWindow(["recorded"], { calls: [call("codex/session-3")] });
  const of = (id: string) => [happened(1, "read", 100, { call: id })];
  await shown.answer("app.events", page(5, of("codex/session-3")));
  await shown.news(6, { calls: [call("codex/thread")] });
  expect(ids()).toEqual([]);
  // The question for the news was on its way when the name came; nobody waits for its answer.
  const [, late, first] = shown.asked("app.events");
  await late!.answer(page(6, of("codex/session-3")));
  expect(ids()).toEqual([]);
  expect(first?.params).toEqual({ project: "one", limit: 1000 });
  await first!.answer(page(6, of("codex/thread")));
  expect(recorded().model.events[0]?.call).toBe("codex/thread");
  expect(params()).toHaveLength(3);
});

it("another project begins with nothing, and a late answer for the first is not taken", async () => {
  const projects = [project("one"), project("two")];
  shown = await openWindow(["recorded"], { projects });
  const [late] = shown.asked("app.events");
  useView.getState().showProject("two");
  expect(recorded()).toMatchObject({ project: "two", state: "loading" });
  await late!.answer(page(5, [happened(1, "read", 100)]));
  expect(ids()).toEqual([]);
  expect(params().at(-1)).toEqual({ project: "two", limit: 1000 });
});

it("a project whose records were emptied has nothing until it is called again", async () => {
  shown = await openWindow();
  await shown.answer("app.events", page(5, [happened(1, "read", 100)]));
  await shown.news(6, { projects: [] });
  expect(recorded()).toMatchObject({ project: null });
  expect(ids()).toEqual([]);
});

it("a failure is said, keeps what is there, and is asked once more", async () => {
  shown = await openWindow();
  await shown.refuse("app.events", "The store is damaged.");
  expect(recorded()).toMatchObject({
    state: "failed",
    problem: { message: "The store is damaged." },
  });
  readAgain();
  await shown.answer("app.events", page(5, [happened(1, "read", 100)]));
  expect(recorded()).toMatchObject({ state: "ready", problem: null });
  await shown.news(6);
  await shown.refuse("app.events", "Busy.");
  expect(recorded()).toMatchObject({ state: "ready", problem: { message: "Busy." } });
  expect(ids()).toEqual([1]);
});

it("coming back to Pro asks only for what is new", async () => {
  shown = await openWindow([]);
  let stop = startRecorded();
  await shown.answer("app.events", page(5, [happened(1, "read", 100)]));
  stop();
  await shown.news(8);
  expect(params()).toHaveLength(1);
  stop = startRecorded();
  expect(params()[1]).toEqual({ project: "one", after: 5, limit: 5000 });
  await shown.answer("app.events", page(8, []));
  expect(ids()).toEqual([1]);
  stop();
  expect(Date.now()).toBe(NOW);
});
