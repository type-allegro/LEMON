import { afterEach, describe, expect, it } from "vitest";
import type { AppEvent } from "../../../shared/app.ts";
import { setLanguage } from "../../l10n/index.ts";
import { call } from "../../state/testing.ts";
import { build } from "../timeline/calc/index.ts";
import { lastChecks, shortNumber, tasksAt } from "./numbers.ts";

const event = (id: number, change: Partial<AppEvent>): AppEvent => ({
  id,
  at: id * 10,
  until: id * 10 + 5,
  call: "codex/a",
  actor: "codex",
  subagent: null,
  kind: "check",
  ok: true,
  text: { code: "event.line", args: {}, text: "npm test" },
  files: [],
  created: [],
  deleted: [],
  lines: null,
  tests: { passed: 1, total: 1 },
  step: null,
  prompt: null,
  ...change,
});
const CALLS = [call("codex/a"), call("codex/copy", { run: "run-1", origin: "app" })];
const last = (events: AppEvent[], at: number | null = null) =>
  lastChecks(build(events, null, CALLS), at)?.id ?? null;

describe("the last checks", () => {
  it("are those that ended last, passed or not", () => {
    expect(last([])).toBeNull();
    expect(last([event(1, {}), event(2, { ok: false })])).toBe(2);
    // The one that began first took longer.
    expect(last([event(1, { until: 90 }), event(2, {})])).toBe(1);
  });

  it("are not those that go on or whose result nobody told", () => {
    expect(last([event(1, {}), event(2, { until: null, ok: null })])).toBe(1);
    expect(last([event(1, {}), event(2, { ok: null })])).toBe(1);
  });

  it("are not those of an agent in its copy, but those of a merged result", () => {
    expect(last([event(1, {}), event(2, { call: "codex/copy" })])).toBe(1);
    expect(last([event(1, {}), event(2, { call: null, actor: "other" })])).toBe(2);
  });

  it("had ended at an earlier time", () => {
    const events = [event(1, {}), event(2, { until: 40 }), event(5, {})];
    expect(last(events, 30)).toBe(1);
    expect(last(events, 40)).toBe(2);
    expect(last(events, 9)).toBeNull();
  });
});

it("a task counts while it waits or goes on, and at an earlier time when it did then", () => {
  const model = build(
    [
      event(1, { kind: "prompt", until: 10 }),
      event(2, { kind: "edit", prompt: 1 }),
      event(6, { kind: "edit", prompt: 1, call: "codex/b" }),
      event(7, { kind: "prompt", until: 70, call: "codex/c" }),
      event(8, { kind: "edit", prompt: 7, call: "codex/c" }),
    ],
    null,
    [call("codex/a", { state: "idle" }), call("codex/c")],
  );
  expect(tasksAt(model, 200, null)).toBe(1);
  expect(tasksAt(model, 200, 72)).toBe(1);
  expect(tasksAt(model, 200, 5)).toBe(0);
});

describe("a large number", () => {
  afterEach(() => setLanguage("en"));
  it("is short in both languages", () => {
    const all = [0, 940, 8_300, 830_000, 1_200_000, 460_000];
    expect(all.map(shortNumber)).toEqual(["0", "940", "8.3k", "830k", "1.2M", "460k"]);
    setLanguage("ko");
    expect([940, 830_000, 1_200_000, 460_000].map(shortNumber)).toEqual([
      "940",
      "83만",
      "120만",
      "46만",
    ]);
  });
});
