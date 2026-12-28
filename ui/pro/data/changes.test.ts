// What was changed on the day on screen: asked once after the events, again after a change, for an
// earlier time as it was then, and anew when another day begins.
import { afterEach, expect, it } from "vitest";
import type { ChangeSet } from "../../../shared/app.ts";
import { settle } from "../../state/testing.ts";
import { showAt } from "../state.ts";
import { dayStart } from "../timeline/calc/index.ts";
import { MINUTE, NOON } from "../timeline/calc/madeEvents.ts";
import { countOf, readChangesAgain, useChanges } from "./changes.ts";
import { happened, NOW, openWindow, page, type Window } from "./testing.ts";

let shown: Window;
afterEach(() => shown.stop());
const changes = () => useChanges.getState();
const params = () => shown.asked("app.changes").map((asked) => asked.params);
const TODAY = dayStart(NOW);

const set = (task: string, more: Partial<ChangeSet> = {}): ChangeSet => ({
  task,
  run: null,
  at: NOON,
  agents: ["codex"],
  files: [],
  reverted: false,
  ...more,
});

it("is asked for once, after the events", async () => {
  shown = await openWindow(["recorded", "changes"]);
  expect(params()).toEqual([]);
  await shown.answer("app.events", page(5, [happened(1, "edit", 100)]));
  expect(params()).toEqual([{ project: "one", since: TODAY }]);
  const sets = [set("step:a"), set("step:b", { reverted: true })];
  await shown.answer("app.changes", { sets, files: [{ path: "a.ts" }] });
  await shown.wait(5000);
  expect(changes()).toMatchObject({ state: "ready", sets, files: [{ path: "a.ts" }] });
  expect(countOf(changes())).toBe(1);
  expect(params()).toHaveLength(1);
});

it("is asked for again after a change and not after a read", async () => {
  shown = await openWindow(["recorded", "changes"]);
  await shown.answer("app.events", page(5, [happened(1, "edit", 100)]));
  await shown.answer("app.changes", { sets: [], files: [] });
  await shown.wait(1000);
  await shown.news(6);
  await shown.answer("app.events", page(6, [happened(2, "read", 101)]));
  await shown.wait(1000);
  expect(params()).toHaveLength(1);
  await shown.news(7);
  await shown.answer("app.events", page(7, [happened(3, "commit", 102)]));
  expect(params()).toHaveLength(2);
});

it("an earlier time asks up to the last change before it, and moving on asks only when that is another", async () => {
  shown = await openWindow(["recorded", "changes"]);
  const events = [happened(1, "edit", 60), happened(2, "read", 70), happened(3, "edit", 90)];
  await shown.answer("app.events", page(5, events));
  await shown.answer("app.changes", { sets: [], files: [] });
  await shown.wait(1000);
  showAt(NOON + 75 * MINUTE);
  await settle();
  expect(params()[1]).toEqual({ project: "one", since: TODAY, until: NOON + 60 * MINUTE });
  await shown.answer("app.changes", { sets: [set("step:a")], files: [] });
  await shown.wait(1000);
  showAt(NOON + 80 * MINUTE);
  await shown.wait(1000);
  expect(params()).toHaveLength(2);
  expect(changes().sets).toHaveLength(1);
  // Before the first change of the day there is nothing, without a question.
  showAt(NOON + 30 * MINUTE);
  await shown.wait(1000);
  expect(changes()).toMatchObject({ sets: [], state: "ready", until: TODAY });
  expect(params()).toHaveLength(2);
  showAt(null);
  await settle();
  expect(params()[2]).toEqual({ project: "one", since: TODAY });
});

it("begins anew when the day does", async () => {
  shown = await openWindow(["recorded", "changes"]);
  await shown.answer("app.events", page(5, [happened(1, "edit", 100)]));
  await shown.answer("app.changes", { sets: [set("step:a")], files: [] });
  await shown.wait(10 * 60 * MINUTE);
  expect(params()).toHaveLength(2);
  expect(params()[1]).toEqual({ project: "one", since: dayStart(NOW + 10 * 60 * MINUTE) });
});

it("says why it could not be read, keeps what is there and asks once more", async () => {
  shown = await openWindow(["recorded", "changes"]);
  await shown.answer("app.events", page(5, [happened(1, "edit", 100)]));
  await shown.refuse("app.changes", "git is missing.");
  expect(changes()).toMatchObject({ state: "failed", problem: { message: "git is missing." } });
  readChangesAgain();
  await shown.answer("app.changes", { sets: [set("step:a")], files: [] });
  expect(changes()).toMatchObject({ state: "ready", problem: null });
  await shown.wait(1000);
  await shown.news(6);
  await shown.answer("app.events", page(6, [happened(2, "edit", 101)]));
  await shown.refuse("app.changes", "Busy.");
  expect(changes()).toMatchObject({ state: "ready", problem: { message: "Busy." } });
  expect(changes().sets).toHaveLength(1);
});
