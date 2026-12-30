import { expect, it } from "vitest";
import type { AppEvent } from "../../../shared/app.ts";
import type { SceneClip } from "../../scene/clips.ts";
import { A, B, made, madeCall, min, MINUTE } from "../../scene/testing.ts";
import {
  checksOf,
  filesOf,
  knownAt,
  rangeOf,
  spanOf,
  speaksOf,
  sumsOf,
  workedMinutes,
} from "./pieces.ts";

const calls = [madeCall(A), madeCall(B)];
const did = (
  id: number,
  kind: AppEvent["kind"],
  from: number,
  to: number | null,
  more: Partial<AppEvent> = {},
) =>
  made(id, kind, min(from), { until: to === null ? null : min(to), call: A, step: "s", ...more });
const edit = (id: number, from: number, to: number, file: string, added: number, removed = 0) =>
  did(id, "edit", from, to, { ok: true, files: [file], lines: { added, removed } });
const clip = (more: Partial<SceneClip>): SceneClip => ({
  ...{ id: "c", kind: "work", call: A, step: "s", feature: "f", prompt: null },
  ...{ from: min(0), to: min(10), parts: [], lines: { added: 0, removed: 0 } },
  ...{ request: null, number: null, ...more },
});
const minutes = (time: number) => (time - min(0)) / MINUTE;
const told = (pieces: ReturnType<typeof filesOf>) =>
  pieces.map(({ file, from, to, lines }) => [
    ...[file, minutes(from), minutes(to)],
    lines && [lines.added, lines.removed],
  ]);

it("joins the edits of a file that follow each other, with the sum of their lines", () => {
  const events = [
    edit(1, 0, 2, "a.ts", 1, 1),
    edit(2, 2, 4, "a.ts", 3),
    edit(3, 4, 6, "b.ts", 5),
    // The same file again, after a pause.
    edit(4, 9, 11, "a.ts", 2, 2),
  ];
  expect(told(filesOf(events, calls, "edit", min(20)))).toEqual([
    ["a.ts", 0, 4, [4, 1]],
    ["b.ts", 4, 6, [5, 0]],
    ["a.ts", 9, 11, [2, 2]],
  ]);
});

it("lets a file last until its conversation does the next thing within 90 s", () => {
  const events = [
    did(1, "read", 0, 0, { files: ["a.ts"] }),
    did(2, "read", 0, 0, { files: ["b.ts"] }),
    did(3, "read", 0.5, 0.5, { files: ["c.ts"], call: B }),
    did(4, "read", 1, 1, { files: ["d.ts"] }),
    did(5, "check", 5, 6, { ok: true }),
  ];
  expect(told(filesOf(events, calls, "read", min(20)))).toEqual([
    ["a.ts", 0, 1, null],
    ["b.ts", 0, 1, null],
    ["c.ts", 0.5, 0.5, null],
    ["d.ts", 1, 1, null],
  ]);
});

it("leaves out what was not let through or failed, and lines that several files share", () => {
  const events = [
    did(1, "edit", 0, 1, { ok: false, denied: true, files: ["a.ts"] }),
    did(2, "edit", 1, 2, { ok: false, files: ["b.ts"] }),
    did(3, "edit", 2, 3, { ok: true, files: ["c.ts", "d.ts"], lines: { added: 7, removed: 0 } }),
  ];
  expect(told(filesOf(events, calls, "edit", min(20)))).toEqual([
    ["c.ts", 2, 3, null],
    ["d.ts", 2, 3, null],
  ]);
  expect(sumsOf(events)).toEqual({ files: 2, added: 7, removed: 0, checks: 0, passed: null });
});

it("counts the checks that ran and says how the last one that ended did", () => {
  const events = [
    did(1, "check", 0, 1, { ok: true, tests: { passed: 5, total: 5 } }),
    did(2, "check", 1, 2, { ok: false, tests: { passed: 4, total: 5 } }),
    did(3, "check", 2, 2, { ok: false, denied: true }),
    did(4, "check", 3, null, { ok: null }),
  ];
  expect(sumsOf(events)).toMatchObject({ checks: 3, passed: false });
  expect(checksOf(events, calls, min(4)).map(({ to, running }) => [minutes(to), running])).toEqual([
    [1, false],
    [2, false],
    [4, true],
  ]);
});

it("tells nothing at an earlier moment that came later", () => {
  const events = [
    edit(1, 0, 2, "a.ts", 1),
    edit(2, 3, 6, "b.ts", 9),
    did(3, "check", 4, 7, { ok: false, tests: { passed: 1, total: 2 } }),
    did(4, "message", 8, 8),
  ];
  const known = knownAt(events, calls, min(5));
  expect(known.map(({ id, until, ok, lines, tests }) => [id, until, ok, lines, tests])).toEqual([
    [1, min(2), true, { added: 1, removed: 0 }, null],
    [2, null, null, null, null],
    [3, null, null, null, null],
  ]);
  expect(sumsOf(known)).toEqual({ files: 2, added: 1, removed: 0, checks: 1, passed: null });
  expect(told(filesOf(known, calls, "edit", min(5)))).toEqual([
    ["a.ts", 0, 3, [1, 0]],
    ["b.ts", 3, 5, null],
  ]);
  expect(knownAt(events, calls, null)).toBe(events);
});

it("draws from the first thing in a step to the last, or to now while it goes on", () => {
  const clips = [
    { from: min(1), to: min(4) },
    { from: min(6), to: min(9) },
  ];
  const step = { started: min(1), ended: min(9) };
  const done = spanOf({ ...step, look: "done" }, clips, min(30))!;
  expect([minutes(done.from), minutes(done.to), done.open]).toEqual([1, 9, false]);
  expect(minutes(rangeOf(done).from)).toBe(0);
  expect(minutes(rangeOf(done).to)).toBe(12);
  const waits = spanOf({ ...step, ended: null, look: "waiting" }, clips, min(30))!;
  expect([minutes(waits.to), waits.open]).toEqual([30, true]);
  // One that stopped ends with the last thing that was done.
  expect(spanOf({ ...step, ended: null, look: "stopped" }, clips, min(30))!.to).toBe(min(9));
  // A short one has six minutes all the same.
  const short = rangeOf({ from: min(1), to: min(1), open: false });
  expect(minutes(short.to) - minutes(short.from)).toBe(6);
  expect(spanOf({ look: "done", started: null, ended: null }, [], min(30))).toBeNull();
});

it("counts the minutes that were worked, without those that were waited", () => {
  const step = { started: min(0), ended: min(10) };
  const waits = [
    clip({ kind: "wait", from: min(4), to: min(7) }),
    clip({ kind: "wait", from: min(5), to: min(8), call: B }),
  ];
  expect(workedMinutes(step, [clip({}), ...waits], min(30))).toBe(6);
  const open = [clip({ kind: "wait", from: min(4), to: null })];
  expect(workedMinutes({ ...step, ended: null }, open, min(9))).toBe(4);
});

it("speaks with the conversation that did the last thing, one that is there before one that ended", () => {
  const events = [{ call: A }, { call: B }];
  const step = { calls: [A, B] };
  expect(speaksOf(step, events, calls)?.id).toBe(B);
  const over = [calls[0]!, { ...calls[1]!, ended: { at: min(5), how: "closed" as const } }];
  expect(speaksOf(step, events, over)?.id).toBe(A);
  expect(speaksOf({ calls: [B] }, [{ call: B }], over)?.id).toBe(B);
  expect(speaksOf({ calls: [] }, [], calls)).toBeNull();
});
