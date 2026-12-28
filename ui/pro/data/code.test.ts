// The graph of the code: once after the events, again when something changed it, and never more often
// than it can be read.
import { afterEach, expect, it } from "vitest";
import type { FlowGraph } from "../../../shared/flow.ts";
import { useView } from "../../state/view.ts";
import { project, settle } from "../../state/testing.ts";
import { readCodeAgain, useCode } from "./code.ts";
import { happened, openWindow, page, type Window } from "./testing.ts";

let shown: Window;
afterEach(() => shown.stop());
const code = () => useCode.getState();
const count = (method: string) => shown.asked(method).length;

const graph = (revision: number, more: Partial<FlowGraph> = {}): FlowGraph => ({
  revision,
  level: "file",
  nodes: [],
  edges: [],
  entries: [],
  layers: {},
  clusters: [],
  excluded: { patterns: [], files: 0 },
  indexing: null,
  read: 0,
  ...more,
});
const events = (seq: number, ...list: ReturnType<typeof happened>[]) =>
  shown.answer("app.events", page(seq, list));

it("is asked for once, after the events", async () => {
  shown = await openWindow(["recorded", "code"]);
  expect(count("flow.graph")).toBe(0);
  await events(5, happened(1, "read", 100));
  expect(shown.asked("flow.graph")[0]?.params).toEqual({
    workspace: "one",
    level: "file",
    others: true,
  });
  await shown.answer("flow.graph", graph(3));
  await shown.wait(5000);
  expect(code()).toMatchObject({ project: "one", graph: { revision: 3 }, problem: null });
  expect(count("flow.graph")).toBe(1);
});

it("is asked for again after a change, and not after a read", async () => {
  shown = await openWindow(["recorded", "code"]);
  await events(5, happened(1, "read", 100));
  await shown.answer("flow.graph", graph(3));
  await shown.wait(5000);
  await shown.news(6);
  await shown.answer("flow.status", { revision: 3 });
  await events(6, happened(2, "read", 101));
  await shown.wait(5000);
  expect(count("flow.graph")).toBe(1);
  await shown.news(7);
  await events(7, happened(3, "edit", 102));
  await shown.answer("flow.status", { revision: 3 });
  await shown.wait(5000);
  await shown.answer("flow.graph", graph(4));
  expect(code().graph?.revision).toBe(4);
});

it("sees a branch that was switched, which nobody recorded", async () => {
  shown = await openWindow(["recorded", "code"]);
  await events(5, happened(1, "read", 100));
  await shown.answer("flow.graph", graph(3));
  await shown.wait(5000);
  await shown.news(6);
  await events(6);
  await shown.answer("flow.status", { revision: 9 });
  await shown.answer("flow.graph", graph(9));
  expect(code().graph?.revision).toBe(9);
});

it("looks twice a second while a large project is read for the first time", async () => {
  shown = await openWindow(["recorded", "code"]);
  await events(5, happened(1, "read", 100));
  await shown.answer("flow.graph", graph(0, { indexing: { done: 10, total: 900 } }));
  expect(code().graph?.indexing).toEqual({ done: 10, total: 900 });
  await shown.wait(499);
  expect(count("flow.graph")).toBe(1);
  await shown.wait(1);
  await shown.answer("flow.graph", graph(1));
  await shown.wait(5000);
  expect(count("flow.graph")).toBe(2);
});

it("says why it could not be read and asks once more", async () => {
  shown = await openWindow(["recorded", "code"]);
  await events(5, happened(1, "read", 100));
  await shown.refuse("flow.graph", "The folder is gone.");
  expect(code()).toMatchObject({ graph: null, problem: { message: "The folder is gone." } });
  readCodeAgain();
  await shown.answer("flow.graph", graph(1));
  expect(code()).toMatchObject({ graph: { revision: 1 }, problem: null });
});

it("another project begins without a graph", async () => {
  shown = await openWindow(["recorded", "code"], { projects: [project("one"), project("two")] });
  await events(5, happened(1, "read", 100));
  const [late] = shown.asked("flow.graph");
  useView.getState().showProject("two");
  await settle();
  await late!.answer(graph(3));
  expect(code()).toMatchObject({ project: "two", graph: null });
  await shown.answer("app.events", page(5, []));
  expect(shown.asked("flow.graph")[1]?.params).toMatchObject({ workspace: "two" });
});
