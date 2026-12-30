// What the status row says of each agent (docs/design/canvas-timeline/SPEC.md 8.1).
import { expect, it } from "vitest";
import type { AppEvent } from "../../../shared/app.ts";
import { A, B, made, min } from "../../scene/testing.ts";
import type { Scene } from "../../scene/types.ts";
import { agentsNow } from "./agents.ts";

type Part = Parameters<typeof agentsNow>[0];
const call = (id: string, step: string | null, more: object = {}) => ({
  ...{ id, agent: id.split("/")[0], step, state: "working", ended: null, ...more },
});
const step = (id: string, look: string, ...calls: string[]) => ({ id, look, calls });
const scene = (more: object): Part =>
  ({
    calls: [call(A, "a")],
    steps: [step("a", "doing", A)],
    requests: [],
    end: null,
    ...more,
  }) as unknown as Part & Scene;
const does = (events: AppEvent[], more: object = {}) =>
  agentsNow(scene(more), events).map(({ agent, does: what }) => `${agent} ${what}`);

it("an agent on a step does what its conversation did last", () => {
  const on = (kind: AppEvent["kind"], more: Partial<AppEvent> = {}) =>
    does([made(1, kind, min(1), { until: null, ...more })]);
  expect(on("read")).toEqual(["claude-code read"]);
  expect(on("edit", { until: min(2), ok: true, files: ["x"] })).toEqual(["claude-code edit"]);
  expect(on("check")).toEqual(["claude-code check"]);
  expect(on("check", { until: min(2), ok: false })).toEqual(["claude-code failed"]);
  expect(on("check", { until: min(2), ok: true })).toEqual(["claude-code work"]);
  expect(on("read", { call: B, actor: "codex" })).toEqual(["claude-code work"]);
});

it("one that is asked for waits, one whose conversation ended stopped", () => {
  const steps = [step("a", "waiting", A)];
  expect(does([], { steps, requests: [{ agent: "claude-code", holds: true }] })).toEqual([
    "claude-code waiting",
  ]);
  const ended = call(A, "a", { state: "ended", ended: min(3) });
  expect(does([], { calls: [ended], steps: [step("a", "stopped", A)] })).toEqual([
    "claude-code stopped",
  ]);
});

it("one that works goes before what waits elsewhere, and the agents have their order", () => {
  const calls = [call(B, "b"), call(A, "a"), call("claude-code/z", "z")];
  const steps = [
    step("a", "doing", A),
    step("b", "doing", B),
    step("z", "waiting", "claude-code/z"),
  ];
  const requests = [{ agent: "claude-code", holds: true }];
  const events = [made(1, "read", min(1), { until: null })];
  expect(does(events, { calls, steps, requests })).toEqual(["claude-code read", "codex work"]);
});

it("each has the conversation in which it does that", () => {
  const of = (events: AppEvent[], more: object) =>
    agentsNow(scene(more), events).map(({ call: id }) => id);
  const other = "claude-code/z";
  const both = [call(A, "a"), call(other, "z")];
  const steps = [step("a", "done", A), step("z", "doing", other)];
  expect(of([], { calls: both, steps })).toEqual([other]);
  // The one that asks, before the one that lives beside it.
  const idle = both.map((one) => ({ ...one, step: null, state: "idle" }));
  const requests = [{ agent: "claude-code", holds: true, call: A }];
  expect(of([], { calls: idle, steps: [], requests })).toEqual([A]);
  expect(of([], { calls: idle, steps: [step("a", "stopped", A)] })).toEqual([A]);
  // With nothing to say, the last one that lives; once all have ended the last of them.
  const [first, last] = idle;
  expect(of([], { calls: [first, { ...last, ended: min(3) }], steps: [] })).toEqual([A]);
  const over = idle.map((one) => ({ ...one, state: "ended", ended: min(3) }));
  expect(of([], { calls: over, steps: [] })).toEqual([other]);
});

it("one without a step has its turn to come, is done, or does nothing", () => {
  const calls = [call(A, null, { state: "idle" })];
  const end = { steps: { b: { why: "todo", call: A } } };
  expect(does([], { calls, steps: [step("a", "done", A)], end })).toEqual(["claude-code turn"]);
  expect(does([], { calls, steps: [step("a", "done", A)] })).toEqual(["claude-code done"]);
  expect(does([], { calls, steps: [] })).toEqual(["claude-code idle"]);
});

it("an agent of a paired computer stands for itself, behind those of this one", () => {
  const far = `${B}@h-0000000000000001`;
  const calls = [call(far, "a"), call(B, null, { state: "idle" }), call(A, "b")];
  const steps = [step("a", "doing", far), step("b", "doing", A)];
  const all = agentsNow(scene({ calls, steps }), []);
  expect(all.map(({ agent, does: what, call: id }) => [agent, what, id])).toEqual([
    ["claude-code", "work", A],
    ["codex", "idle", B],
    ["codex", "work", far],
  ]);
  // What it asks is not what the one here waits for.
  const requests = [{ agent: "codex", holds: true, call: far }];
  const idle = calls.map((one) => ({ ...one, step: null, state: "idle" }));
  expect(
    agentsNow(scene({ calls: idle, steps: [], requests }), []).map(({ does: what }) => what),
  ).toEqual(["idle", "idle", "waiting"]);
});
