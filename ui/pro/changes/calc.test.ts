import { expect, test } from "vitest";
import type { AppEvent, Call, ChangeSet } from "../../../shared/app.ts";
import type {
  ChangeEdit,
  ChangeFile,
  ChangeFileDetail,
  RunFilePart,
} from "../../../shared/changes.ts";
import type { Coded, Decision } from "../../../shared/journal.ts";
import { build, dayStart } from "../timeline/calc/index.ts";
import {
  assumedIn,
  checkedAfter,
  daysOf,
  entriesOf,
  firstSentence,
  isBy,
  scopeOf,
  shownOf,
  textsOf,
  undoAllOf,
  undoOf,
  whatOf,
  whyOf,
} from "./calc.ts";

const said = (text: string): Coded => ({ code: "x", args: {}, text });
const set = (task: string, more: Partial<ChangeSet> = {}): ChangeSet => ({
  ...{ task, run: null, at: 1, agents: ["codex"], files: [], reverted: false },
  ...more,
});

// ---- the set on screen -------------------------------------------------------------------------

const SETS = [
  set("step:b"),
  set("step:a", { run: "r1" }),
  set("step:a"),
  set("own", { agents: [] }),
];

test("without a choice the newest set is shown, and nothing without sets", () => {
  expect(shownOf(null, SETS)).toEqual({ task: "step:b", run: null, letter: null, set: SETS[0] });
  expect(shownOf({ kind: "file", path: "a" }, SETS)?.task).toBe("step:b");
  expect(shownOf(null, [])).toBeNull();
});

test("a task with an applied Run and edits of its own has two sets", () => {
  expect(shownOf({ kind: "task", key: "step:a" }, SETS)?.set).toBe(SETS[2]);
  expect(shownOf({ kind: "task", key: "step:a", run: "r1" }, SETS)?.set).toBe(SETS[1]);
  const applied = shownOf({ kind: "task", key: "step:a" }, SETS.slice(0, 2));
  expect(applied).toMatchObject({ run: "r1", set: SETS[1] });
});

test("the result of a Run is asked for from any step its agents took", () => {
  const asked = shownOf({ kind: "task", key: "step:c", run: "r1" }, SETS);
  expect(asked).toEqual({ task: "step:a", run: "r1", letter: null, set: SETS[1] });
  const waiting = shownOf({ kind: "task", key: "step:c", run: "r2" }, SETS);
  expect(waiting).toEqual({ task: "step:c", run: "r2", letter: null, set: null });
});

test("a task without changes and a copy have no set", () => {
  expect(shownOf({ kind: "task", key: "step:c" }, SETS)).toEqual({
    ...{ task: "step:c", run: null, letter: null, set: null },
  });
  expect(shownOf({ kind: "task", key: "step:a", run: "r1", letter: "b" }, SETS)).toEqual({
    ...{ task: "step:a", run: "r1", letter: "b", set: null },
  });
});

test("the filter tells everything, one agent and the person apart", () => {
  const by = (who: Parameters<typeof isBy>[0]) =>
    SETS.filter((one) => isBy(who, one)).map(({ task }) => task);
  expect(by("all")).toHaveLength(4);
  expect(by("own")).toEqual(["own"]);
  expect(by("codex")).toEqual(["step:b", "step:a", "step:a"]);
  expect(by("cursor")).toEqual([]);
});

test("the scope of the lines is that of section 12.7", () => {
  const day = { since: 5, until: null };
  expect(scopeOf({ task: "own", run: null }, day)).toEqual({ task: "own", since: 5 });
  expect(scopeOf({ task: "own", run: null }, { since: 5, until: 9 })).toEqual({
    ...{ task: "own", since: 5, until: 9 },
  });
  expect(scopeOf({ task: "step:a", run: "r1" }, day)).toEqual({ run: "r1" });
});

// ---- a file ------------------------------------------------------------------------------------

test("a reason ends with its first sentence", () => {
  expect(firstSentence("Warns after saving. The rest is as before.")).toBe("Warns after saving");
  expect(firstSentence("Reads src/a.mjs v1.2 only. Then more")).toBe("Reads src/a.mjs v1.2 only");
  expect(firstSentence("Really? Yes.")).toBe("Really?");
  expect(firstSentence("날짜를 먼저 읽습니다. 그다음은 같습니다.")).toBe("날짜를 먼저 읽습니다");
  expect(firstSentence("One line\nand another")).toBe("One line");
  expect(firstSentence("Waits…")).toBe("Waits…");
  expect(firstSentence("And so on...")).toBe("And so on...");
});

const edit = (event: number, more: Partial<ChangeEdit> = {}): ChangeEdit => ({
  ...{ event, at: event, actor: "codex", tool: "codex", session: 1, episode: 1, number: 1 },
  ...{ step: null, instruction: null, via: null, confidence: null, added: 1, removed: 0 },
  ...{ version: event, revertable: true },
  ...more,
});
const step = (text: string, textCode: Coded | null = null): ChangeEdit["step"] => ({
  ...{ id: 1, kind: "progress", text, textCode, provenance: "claim" },
});
const file = (path: string, more: Partial<ChangeFile> = {}): ChangeFile => ({
  ...{ path, tree: "", status: "modified", added: 2, removed: 1, base: 1, head: 2 },
  edits: [edit(1)],
  verification: { then: "none", now: "none", text: said("") },
  confidence: { level: "exact", percent: null, reason: said("") },
  revertable: true,
  ...more,
});
const SCOPE = { task: "step:a", since: 0 };

test("the reason is the agent's own, of the newest edit that has one", () => {
  expect(whyOf(file("a", { edits: [edit(3), edit(2, { step: step("New.") }), edit(1)] }))).toBe(
    "New",
  );
  expect(whyOf(file("a", { edits: [edit(3, { step: step("Edited a", said("x")) })] }))).toBeNull();
});

test("the file that was changed last comes first", () => {
  const files = [
    file("a", { edits: [edit(4)] }),
    file("b", { edits: [edit(9), edit(1)] }),
    file("c", { edits: [edit(4)] }),
  ];
  expect(entriesOf(files, SCOPE, null).map(({ path }) => path)).toEqual(["b", "a", "c"]);
});

test("the version of a file is another one when its text is, and only then", () => {
  const version = (more: Partial<ChangeFile>) =>
    entriesOf([file("a", more)], SCOPE, null)[0]!.version;
  expect(version({})).toBe(version({ confidence: { ...file("a").confidence, level: "exact" } }));
  expect(version({ head: 3 })).not.toBe(version({}));
  expect(version({ edits: [edit(2), edit(1)] })).not.toBe(version({}));
});

const part = (agent: string, more: Partial<RunFilePart> = {}): RunFilePart => ({
  ...{ agent, tool: "codex", status: "modified", added: 7, removed: 0, taken: "pending" },
  ...more,
});
const ofRun = (merged: boolean, ...parts: RunFilePart[]) =>
  file("a", { run: { merged, by: merged ? "a" : null, parts } });

test("before the merge each copy has its version, and one copy has only its own files", () => {
  const both = ofRun(false, part("a"), part("b", { tool: "claude-code", added: 5 }));
  const all = entriesOf([both], { run: "r1" }, null);
  expect(all.map(({ letter, agents, added }) => [letter, agents, added])).toEqual([
    ["a", ["codex"], 7],
    ["b", ["claude-code"], 5],
  ]);
  expect(new Set(all.map(({ id }) => id)).size).toBe(2);
  const other = { ...ofRun(false, part("a")), path: "only a" };
  const one = entriesOf([both, other], { run: "r1" }, "b");
  expect(one.map(({ path, letter, added }) => [path, letter, added])).toEqual([["a", "b", 5]]);
  expect(entriesOf([ofRun(true, part("a"))], { run: "r1" }, null)[0]).toMatchObject({
    ...{ letter: null, added: 2 },
  });
});

const detail = (more: Partial<ChangeFileDetail>): ChangeFileDetail => ({
  ...file("a"),
  ...{ baseText: "old", headText: "new" },
  ...more,
});
const of = (status: ChangeFile["status"], letter: string | null = null) => ({ status, letter });

test("both texts of a file, or why there are none", () => {
  expect(textsOf(of("modified"), detail({}))).toEqual({ before: "old", after: "new" });
  expect(textsOf(of("added"), detail({ baseText: null }))).toEqual({ before: "", after: "new" });
  expect(textsOf(of("deleted"), detail({ headText: null }))).toEqual({ before: "old", after: "" });
  expect(textsOf(of("modified"), detail({ headText: null }))).toEqual({ missing: "noText" });
  expect(textsOf(of("modified"), detail({ baseText: null }))).toEqual({ missing: "noBefore" });
  expect(textsOf(of("added"), detail({ baseText: null, headText: "" }))).toEqual({
    missing: "empty",
  });
});

test("the text of a copy is that of its part", () => {
  const { run } = ofRun(false, part("a", { headText: "in a" }), part("b", { headText: null }));
  const copies = detail({ headText: null, run });
  expect(textsOf(of("modified", "a"), copies)).toEqual({ before: "old", after: "in a" });
  expect(textsOf(of("modified", "b"), copies)).toEqual({ missing: "noText" });
  expect(textsOf(of("modified"), copies)).toEqual({ missing: "pending" });
});

test("what became of a file besides its lines", () => {
  const what = (status: ChangeFile["status"], kinds = {}) => whatOf({ status, kinds });
  expect(what("modified")).toEqual([]);
  expect(what("added", { kind: "file" })).toEqual(["added"]);
  expect(what("added", { kind: "link" })).toEqual(["added", "link"]);
  expect(what("modified", { kind: "program", was: "file" })).toEqual(["program"]);
  expect(what("modified", { kind: "file", was: "program" })).toEqual(["noProgram"]);
  expect(what("modified", { kind: "file", was: "link" })).toEqual(["noLink"]);
});

// ---- undo --------------------------------------------------------------------------------------

test("an undo has the scope of the lines", () => {
  const [entry] = entriesOf([file("a", { tree: "../t" })], SCOPE, null);
  expect(undoOf(entry!)).toEqual({ kind: "file", scope: SCOPE, path: "a", tree: "../t" });
  expect(undoOf({ ...entry!, scope: { run: "r1" } })).toEqual({
    ...{ kind: "file", run: "r1", path: "a", tree: "../t" },
  });
  expect(undoOf({ ...entry!, revertable: said("No") })).toBeNull();
});

test("an undo of a set leaves out what cannot be undone", () => {
  const files = [file("a"), file("b", { revertable: said("No") }), file("c")];
  expect(undoAllOf(files, SCOPE)).toEqual({
    ...{ kind: "files", scope: SCOPE, paths: ["a", "c"], tree: "" },
  });
  expect(undoAllOf([files[0]!, file("c", { tree: "../t" })], SCOPE)).toEqual({
    ...{ kind: "files", scope: SCOPE },
    files: [
      { path: "a", tree: "" },
      { path: "c", tree: "../t" },
    ],
  });
  expect(undoAllOf(files, { run: "r1" })).toEqual({ kind: "run", run: "r1" });
  expect(undoAllOf([files[1]!], SCOPE)).toBeNull();
  const many = Array.from({ length: 5001 }, (_, i) => file(`f${i}`));
  expect(undoAllOf(many, SCOPE)).toBeNull();
});

// ---- what a set is about -------------------------------------------------------------------------

const event = (id: number, kind: AppEvent["kind"], more: Partial<AppEvent> = {}): AppEvent => ({
  ...{ id, at: id, until: id, call: "c1", actor: "codex", subagent: null, kind, ok: true },
  ...{ text: said(""), files: [], created: [], deleted: [], lines: null, tests: null },
  ...{ step: null, prompt: null },
  ...more,
});
const call = (id: string, run: string | null) => ({ id, run }) as Call;

test("a check counts when it began after the change, in the project", () => {
  const checks = [
    event(10, "check", { tests: { passed: 5, total: 5 } }),
    event(20, "check", { until: 25, ok: false, tests: { passed: 4, total: 5 } }),
    event(30, "check", { call: "copy" }),
    event(40, "check", { until: null, ok: null }),
  ];
  const model = build(checks, null, [call("c1", null), call("copy", "r1")]);
  expect(checkedAfter(model, 5)).toEqual({ ok: false, at: 25, tests: { passed: 4, total: 5 } });
  expect(checkedAfter(model, 21)).toBeNull();
});

test("a check that nobody told the end of counts without another one, and one that was refused never", () => {
  const checks = [
    event(10, "check"),
    event(20, "check", { ok: null }),
    event(30, "check", { ok: false, denied: true }),
  ];
  const model = build(checks, null, [call("c1", null)]);
  expect(checkedAfter(model, 5)).toEqual({ ok: true, at: 10, tests: null });
  expect(checkedAfter(model, 15)).toEqual({ ok: null, at: 20, tests: null });
  expect(checkedAfter(model, 25)).toBeNull();
});

const decision = (id: number, more: Partial<Decision> = {}): Decision =>
  ({
    ...{ id, value: `d${id}`, status: "assumption", actor: "codex", created: id, event: null },
    ...more,
  }) as Decision;

test("what was assumed belongs to the task of its event", () => {
  const events = [
    event(3, "decision", { prompt: 1 }),
    event(4, "decision", { prompt: 2 }),
    event(5, "decision", { prompt: 1 }),
  ];
  const decisions = [
    decision(3),
    decision(4),
    decision(90, { event: 5 }),
    // Not known by an event: its agent and the time of the task say it.
    decision(6),
    decision(60),
    decision(7, { actor: "cursor" }),
    decision(8, { status: "retired" }),
    decision(9, { actor: "person", status: "decided" }),
  ];
  const task = { key: "prompt:1", agents: ["codex" as const], first: 1, last: 20 };
  const found = assumedIn(decisions, { events, plan: null }, task);
  expect(found.map(({ id }) => id)).toEqual([3, 90, 6]);
});

test("the days with a change, the newest first", () => {
  const day = 24 * 3600_000;
  const noon = new Date(2026, 5, 10, 12).getTime();
  const days = daysOf([noon - 2 * day, noon, noon + 1000, noon - day], dayStart);
  expect(days).toEqual([dayStart(noon), dayStart(noon - day), dayStart(noon - 2 * day)]);
});
