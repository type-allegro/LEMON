// The step of an edit (docs/extension.md sections 6.8, 6.9 and 13): the plan step the agent was on,
// else the work step it had taken; never a check or the closing line.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { editStep, saidEditStep } from "./editStep";
import type { JournalEvent } from "./journal";
import type { PlanItem, PlanStatus, Step, StepKind } from "./session";

const EPISODE = 14;
const T = 1_000_000;

const item = (text: string, status: PlanStatus): PlanItem => ({ text, status, source: "agent" });

let nextId = 0;
function step(kind: StepKind, change: Partial<Step> = {}): Step {
  nextId += 1;
  return {
    id: nextId,
    session: 1,
    episode: EPISODE,
    at: T + nextId * 1000,
    kind,
    text: `${kind} text`,
    textCode: null,
    provenance: "claim",
    source: "report_step",
    kindBy: "agent",
    status: null,
    items: [],
    events: [],
    supersedes: null,
    seq: nextId,
    ...change,
  };
}

const textOf = (s: Step) => s.text;
const edit = (event: number, at: number) => ({ episode: EPISODE, event, at });

describe("editStep with a plan", () => {
  it("is the item in progress of the newest plan step at or before the edit", () => {
    const oldPlan = step("plan", {
      at: T,
      items: [item("Read", "in_progress"), item("Write", "pending")],
    });
    const newPlan = step("plan", {
      at: T + 5000,
      items: [
        item("Read", "completed"),
        item("Add a limits module", "in_progress"),
        item("Test", "pending"),
      ],
    });
    const found = editStep([oldPlan, newPlan], edit(9, T + 6000), textOf);
    expect(found).toEqual({ number: 2, text: "Add a limits module", kind: null });
    // Before the newer plan existed, the older plan is the one in force, and the newer one says that
    // the agent worked on that item.
    expect(editStep([oldPlan, newPlan], edit(9, T + 1000), textOf)).toEqual({
      number: 1,
      text: "Read",
      kind: null,
    });
  });

  it("falls to the next item that waits when none is in progress, as LEMON's inference", () => {
    const plan = step("plan", {
      at: T,
      items: [item("One", "completed"), item("Two", "pending"), item("Three", "pending")],
    });
    const two = { number: 2, text: "Two", kind: null };
    expect(saidEditStep([plan], edit(1, T + 10), textOf)).toEqual({
      ...two,
      provenance: "inference",
    });
    // The agent cannot go on with the first: the next one, not the blocked one.
    const stuck = step("plan", {
      at: T,
      items: [item("One", "blocked"), item("Two", "pending"), item("Three", "pending")],
    });
    expect(editStep([stuck], edit(1, T + 10), textOf)).toEqual(two);
    // The one in progress is what the agent said.
    const said = step("plan", {
      at: T,
      items: [item("One", "completed"), item("Two", "in_progress")],
    });
    expect(saidEditStep([said], edit(1, T + 10), textOf)).toEqual({ ...two, provenance: "claim" });
  });

  describe("that was only stated by then: the agent's next report of it tells, or nobody can say", () => {
    // Every case is one of the evidence sessions of 2026-12-23.
    const stated = (...statuses: PlanStatus[]) =>
      step("plan", {
        at: T,
        items: statuses.map((status, i) => item(`Item ${i + 1}`, status)),
      });
    const report = (kind: StepKind, ...items: PlanItem[]) => step(kind, { at: T + 5000, items });
    const at = (steps: Step[]) => saidEditStep(steps, edit(4, T + 1000), textOf);

    it("names nothing without one, though an item was stated as in progress", () => {
      const plan = stated("in_progress", "pending");
      expect(at([plan])).toBeUndefined();
      expect(at([plan, step("next", { at: T + 400 })])).toBeUndefined();
      const work = step("progress", {
        at: T + 1100,
        text: "Changing src (4 files)",
        provenance: "inference",
        source: "rule:editing-module",
        events: [4],
      });
      expect(at([plan, work])).toMatchObject({ text: "Changing src (4 files)", number: 2 });
    });

    it("names the one item it finishes: as the agent said it, or as LEMON's guess", () => {
      const first = report("progress", item("Item 1", "completed"));
      const claim = { number: 1, text: "Item 1", kind: null, provenance: "claim" };
      expect(at([stated("in_progress", "pending"), first])).toEqual(claim);
      const second = report("progress", item("item  2", "completed"));
      const guess = { number: 2, text: "Item 2", kind: null, provenance: "inference" };
      expect(at([stated("in_progress", "pending"), second])).toEqual(guess);
      expect(at([stated("pending", "pending"), second])).toEqual(guess);
      // The report is a new statement of the plan.
      const again = report("plan", item("Item 1", "completed"), item("Item 2", "in_progress"));
      expect(at([stated("in_progress", "pending"), again])).toEqual(claim);
    });

    it("names nothing when it finishes several at once", () => {
      const all = report("done", item("Item 1", "completed"), item("Item 2", "completed"));
      expect(at([stated("in_progress", "pending"), all])).toBeUndefined();
    });

    it("names the one in progress when it finishes none, as long as the plan still has it", () => {
      const same = report("progress", item("Item 1", "in_progress"));
      expect(at([stated("in_progress", "pending"), same])?.text).toBe("Item 1");
      const other = report("plan", item("Another way", "in_progress"), item("Then", "pending"));
      expect(at([stated("in_progress", "pending"), other])).toBeUndefined();
    });

    it("names the item of a plan of one item", () => {
      expect(at([stated("in_progress")])).toMatchObject({ number: 1, provenance: "claim" });
    });
  });

  it("names no item of a plan that was only stated: nobody said which one an edit is for", () => {
    // As in a real session: one report_step with three items, none of them moved, an edit for each.
    const plan = step("plan", {
      at: T,
      items: [
        item("Update the first comment line of src/storage.js", "pending"),
        item("Build the text in a variable in save()", "pending"),
        item("Add a health category in src/categories.js", "pending"),
      ],
    });
    const work = step("progress", {
      at: T + 900,
      text: "Changing src (2 files)",
      provenance: "inference",
      source: "rule:editing-module",
      events: [5, 6, 7],
    });
    for (const event of [5, 6, 7])
      expect(saidEditStep([plan, work], edit(event, T + event * 100), textOf)).toEqual({
        number: 2,
        text: "Changing src (2 files)",
        kind: null,
        provenance: "inference",
      });
    expect(editStep([plan], edit(5, T + 500), textOf)).toBeUndefined();
  });

  it("adds the kind of the earliest work step that lists the edit, never a check or the end", () => {
    const plan = step("plan", { at: T, items: [item("Add a limits module", "in_progress")] });
    const verify = step("verify", { at: T + 100, events: [7] });
    const fixed = step("fixed", { at: T + 200, events: [7] });
    const progress = step("progress", { at: T + 300, events: [7] });
    const done = step("done", { at: T + 600, events: [7] });
    expect(editStep([plan, verify, progress, fixed, done], edit(7, T + 500), textOf)).toEqual({
      number: 1,
      text: "Add a limits module",
      kind: "fixed",
    });
    expect(editStep([plan, verify, done], edit(7, T + 500), textOf)?.kind).toBeNull();
  });

  it("names no progress after the plan's item, whoever wrote it", () => {
    const plan = step("plan", { at: T, items: [item("Add a limits module", "in_progress")] });
    const said = step("progress", { at: T + 100, events: [7] });
    const seen = step("progress", { at: T + 200, events: [7], source: "rule:editing-module" });
    const only = { number: 1, text: "Add a limits module", kind: null };
    expect(editStep([plan, said], edit(7, T + 500), textOf)).toEqual(only);
    expect(editStep([plan, seen], edit(7, T + 500), textOf)).toEqual(only);
    // What else lists the edit is still told, though the progress came first.
    const fixed = step("fixed", { at: T + 300, events: [7] });
    expect(editStep([plan, said, seen, fixed], edit(7, T + 500), textOf)).toEqual({
      ...only,
      kind: "fixed",
    });
  });

  it("names what an edit did beside the plan in a session a real host recorded, never its progress", () => {
    // tests/ext/recorded.test.mjs holds the file to what the host answers.
    const { editing } = JSON.parse(
      readFileSync(join(process.cwd(), "tests/ext/fixtures/recorded-session.json"), "utf8"),
    ) as { editing: { events: JournalEvent[]; steps: Step[] } };
    // The step "Changing src (2 files)" lists each of its edits, the second one fixed a check too.
    const kinds = editing.events
      .filter(({ detail }) => detail.kind === "edit")
      .map(({ id, at, episode }) => [
        editing.steps.flatMap((s) => (s.events.includes(id) ? [s.kind] : [])).sort(),
        editStep(editing.steps, { episode, event: id, at }, textOf)?.kind,
      ]);
    expect(kinds).toEqual([
      [["progress"], null],
      [["fixed", "progress"], "fixed"],
      [["progress"], null],
    ]);
  });

  it("does not use a plan that came after the edit, nor one whose items are all completed", () => {
    const later = step("plan", { at: T + 9000, items: [item("Later", "in_progress")] });
    expect(editStep([later], edit(3, T), textOf)).toBeUndefined();
    const finished = step("plan", {
      at: T,
      items: [item("A", "completed"), item("B", "completed")],
    });
    const work = step("progress", { at: T + 100, text: "Wrote it", events: [3] });
    expect(editStep([finished, work], edit(3, T + 200), textOf)).toEqual({
      number: 2,
      text: "Wrote it",
      kind: null,
    });
  });

  it("takes the newer plan for an edit made after it replaced the older one", () => {
    const first = step("plan", { at: T, items: [item("Old", "in_progress")] });
    const second = step("plan", {
      at: T + 10,
      items: [item("New", "in_progress")],
      supersedes: first.id,
    });
    expect(editStep([first, second], edit(1, T + 20), textOf)?.text).toBe("New");
  });
});

/** A status update of plan items, as the host stores one: a `progress` step with the items and their new status. */
const update = (at: number, ...items: PlanItem[]) =>
  step("progress", {
    at,
    source: "todo",
    text: items.map((i) => `${i.status}: ${i.text}`).join("; "),
    status: items.length === 1 ? items[0]!.status : null,
    items,
  });

describe("editStep under the plan in force at the edit's time (G8-EDITSTEP-1)", () => {
  it("names the item of the plan the edit was made under, also when a newer plan replaced that plan later", () => {
    const a = step("plan", {
      at: T,
      source: "todo",
      items: [item("a1", "in_progress"), item("a2", "pending")],
    });
    const b = step("plan", {
      at: T + 3000,
      source: "todo",
      items: [item("a1", "completed"), item("b1", "in_progress"), item("b2", "pending")],
      supersedes: a.id,
    });
    expect(editStep([a, b], edit(5, T + 1000), textOf)).toEqual({
      number: 1,
      text: "a1",
      kind: null,
    });
    // A work step that lists the edit still gives the kind, and does not take the plan's place.
    const fixed = step("fixed", { at: T + 2000, text: "Fixed the parser", events: [5] });
    expect(editStep([a, fixed, b], edit(5, T + 1000), textOf)).toEqual({
      number: 1,
      text: "a1",
      kind: "fixed",
    });
  });

  it("takes the item in progress from the status updates up to the edit's time, not the statuses stored with the plan or those of now", () => {
    const a = step("plan", {
      at: T,
      source: "todo",
      items: [item("a1", "in_progress"), item("a2", "pending")],
    });
    const done = update(T + 2000, item("a1", "completed"));
    const started = update(T + 2000, item("a2", "in_progress"));
    const b = step("plan", {
      at: T + 5000,
      source: "todo",
      items: [item("b1", "in_progress")],
      supersedes: a.id,
    });
    const steps = [a, done, started, b];
    expect(editStep(steps, edit(5, T + 1000), textOf)).toEqual({
      number: 1,
      text: "a1",
      kind: null,
    });
    expect(editStep(steps, edit(6, T + 3000), textOf)).toEqual({
      number: 2,
      text: "a2",
      kind: null,
    });
    // With no newer plan, the plan as it stands now (a1 completed, a2 in progress) does not
    // rename the edit made before the updates.
    expect(editStep([a, done, started], edit(5, T + 1000), textOf)?.text).toBe("a1");
    expect(editStep([a, done, started], edit(6, T + 3000), textOf)?.text).toBe("a2");
  });

  it("applies the updates of todo, codex-plan and report_step in time order by the item's text, and none from before the plan", () => {
    const early = update(T - 500, item("c1", "completed"));
    const c = step("plan", {
      at: T,
      source: "codex-plan",
      items: [item("c1", "pending"), item("c2", "pending"), item("c3", "pending")],
    });
    const started = step("progress", {
      at: T + 100,
      source: "codex-plan",
      status: "in_progress",
      items: [item("C1", "in_progress")],
    });
    const done = step("progress", {
      at: T + 200,
      source: "report_step",
      status: "completed",
      items: [item("  c1 ", "completed")],
    });
    const next = step("progress", {
      at: T + 200,
      source: "report_step",
      status: "in_progress",
      items: [item("c2", "in_progress")],
    });
    // Given in any order: time, then ID, decides.
    const steps = [next, done, c, started, early];
    // All three wait: c1 was completed before this plan was stated, which says nothing of it.
    expect(editStep(steps, edit(5, T + 50), textOf)).toBeUndefined();
    expect(editStep(steps, edit(5, T + 150), textOf)).toEqual({
      number: 1,
      text: "c1",
      kind: null,
    });
    expect(editStep(steps, edit(5, T + 250), textOf)).toEqual({
      number: 2,
      text: "c2",
      kind: null,
    });
  });

  it("names the newer plan's item for an edit after it, with that plan's own updates", () => {
    const a = step("plan", {
      at: T,
      source: "todo",
      items: [item("a1", "in_progress"), item("a2", "pending")],
    });
    const b = step("plan", {
      at: T + 3000,
      source: "todo",
      items: [item("b1", "completed"), item("b2", "in_progress"), item("b3", "pending")],
      supersedes: a.id,
    });
    const done = update(T + 4000, item("b2", "completed"));
    const started = update(T + 4000, item("b3", "in_progress"));
    const steps = [a, b, done, started];
    expect(editStep(steps, edit(7, T + 3500), textOf)).toEqual({
      number: 2,
      text: "b2",
      kind: null,
    });
    expect(editStep(steps, edit(7, T + 4500), textOf)).toEqual({
      number: 3,
      text: "b3",
      kind: null,
    });
  });

  it("counts the items of the plan in force, with the items its updates added", () => {
    const a = step("plan", {
      at: T,
      source: "todo",
      items: [item("Read the importer", "completed"), item("Parse both formats", "in_progress")],
    });
    const b = step("plan", {
      at: T + 3000,
      source: "todo",
      items: [
        item("Read the importer", "completed"),
        item("Add a fixture", "completed"),
        item("Write the test", "completed"),
        item("Parse both formats", "in_progress"),
      ],
      supersedes: a.id,
    });
    expect(editStep([a, b], edit(5, T + 1000), textOf)).toEqual({
      number: 2,
      text: "Parse both formats",
      kind: null,
    });
    expect(editStep([a, b], edit(5, T + 4000), textOf)).toEqual({
      number: 4,
      text: "Parse both formats",
      kind: null,
    });
    // Task tools add an item with an update that names no item of the plan: it is counted at the
    // plan's end, from its time on.
    const tasks = step("plan", { at: T, source: "todo", items: [item("t1", "in_progress")] });
    const added = update(T + 100, item("t2", "pending"));
    const done = update(T + 200, item("t1", "completed"));
    const started = update(T + 200, item("t2", "in_progress"));
    const steps = [tasks, added, done, started];
    expect(editStep(steps, edit(9, T + 150), textOf)).toEqual({
      number: 1,
      text: "t1",
      kind: null,
    });
    expect(editStep(steps, edit(9, T + 300), textOf)).toEqual({
      number: 2,
      text: "t2",
      kind: null,
    });
  });

  it("adds no item that only a report_step named, as the host does not", () => {
    const plan = step("plan", {
      at: T,
      items: [item("Read storage", "in_progress"), item("Run the tests", "pending")],
    });
    const update = (source: string) =>
      step("progress", {
        at: T + 1000,
        items: [
          { text: "read storage", status: "completed", source },
          { text: "Run tests", status: "in_progress", source },
        ],
      });
    expect(editStep([plan, update("report_step")], edit(3, T + 2000), textOf)).toMatchObject({
      number: 2,
      text: "Run the tests",
    });
    // A todo list names new tasks this way.
    expect(editStep([plan, update("todo")], edit(3, T + 2000), textOf)).toMatchObject({
      number: 3,
      text: "Run tests",
    });
  });
});

describe("editStep after the agent is done with its plan (section 6.9)", () => {
  const plan = () =>
    step("plan", { at: T, items: [item("Ask", "in_progress"), item("Fix", "pending")] });

  it("names no item for an edit after the agent's done step, only a work step that lists it", () => {
    const steps = [
      plan(),
      update(T + 300, item("Ask", "in_progress")),
      step("done", { at: T + 1000, text: "Both are in" }),
    ];
    expect(editStep(steps, edit(5, T + 500), textOf)?.text).toBe("Ask");
    expect(editStep(steps, edit(6, T + 1500), textOf)).toBeUndefined();
    const work = step("progress", { at: T + 1600, text: "Changing src (2 files)", events: [6] });
    expect(editStep([...steps, work], edit(6, T + 1500), textOf)).toEqual({
      number: 4,
      text: "Changing src (2 files)",
      kind: null,
    });
  });

  it("names one again once the agent went on with the plan", () => {
    const steps = [
      plan(),
      step("done", { at: T + 1000 }),
      update(T + 2000, item("Ask", "completed")),
      update(T + 2000, item("Fix", "in_progress")),
    ];
    expect(editStep(steps, edit(5, T + 1500), textOf)).toBeUndefined();
    expect(editStep(steps, edit(6, T + 2500), textOf)).toMatchObject({ number: 2, text: "Fix" });
  });

  it("names none in the next episode when the plan was only sent once (Claude Code)", () => {
    const sent = plan();
    const next = { episode: EPISODE + 1, event: 9, at: T + 5000 };
    expect(editStep([sent], next, textOf)).toBeUndefined();
    // A report_step that names no item of the plan is not of the plan.
    const other = step("progress", {
      episode: EPISODE + 1,
      at: T + 4000,
      items: [{ text: "Something else", status: "in_progress", source: "report_step" }],
    });
    expect(editStep([sent, other], next, textOf)).toBeUndefined();
  });
});

describe("editStep under a plan stated in an earlier episode of the session (section 9.1)", () => {
  it("names the item of the session's plan in force for an edit in a later episode that went on with it, until a newer plan replaces it", () => {
    // Episode 1 states the plan; episode 2 has none of its own, only a work step and status
    // updates; episode 3 states a newer plan. The steps are the session's.
    const first = step("plan", {
      episode: 1,
      at: T,
      source: "todo",
      items: [item("a1", "in_progress"), item("a2", "pending")],
    });
    const work = step("cause", {
      episode: 2,
      at: T + 1000,
      text: "Wrote the parser",
      events: [21],
    });
    const done = step("progress", {
      episode: 2,
      at: T + 2000,
      source: "todo",
      status: "completed",
      items: [item("a1", "completed")],
    });
    const started = step("progress", {
      episode: 2,
      at: T + 2000,
      source: "todo",
      status: "in_progress",
      items: [item("a2", "in_progress")],
    });
    const newer = step("plan", {
      episode: 3,
      at: T + 5000,
      source: "todo",
      items: [item("b0", "completed"), item("b1", "in_progress")],
      supersedes: first.id,
    });
    const steps = [first, work, done, started, newer];
    const at = (episode: number, event: number, time: number) =>
      editStep(steps, { episode, event, at: time }, textOf);
    // Before episode 2 touched episode 1's plan, its edit names its own work step.
    expect(at(2, 21, T + 1500)).toEqual({ number: 1, text: "Wrote the parser", kind: null });
    // From its status updates on, an edit of episode 2 names that plan, the updates applied; the
    // kind is still that of the work step that lists it.
    expect(at(2, 22, T + 2500)).toEqual({ number: 2, text: "a2", kind: null });
    expect(at(2, 21, T + 2500)).toEqual({ number: 2, text: "a2", kind: "cause" });
    // Episode 3 did not touch it before its own plan.
    expect(at(3, 31, T + 4000)).toBeUndefined();
    // After the newer plan, its item, numbered in it.
    expect(at(3, 32, T + 6000)).toEqual({ number: 2, text: "b1", kind: null });
  });

  it("still numbers a work step among its own episode's current steps when no plan was in force", () => {
    const other = step("progress", { episode: 1, at: T, text: "Read the code", events: [1] });
    const work = step("progress", { episode: 2, at: T + 100, text: "Wrote it", events: [5] });
    expect(editStep([other, work], { episode: 2, event: 5, at: T + 200 }, textOf)).toEqual({
      number: 1,
      text: "Wrote it",
      kind: null,
    });
  });
});

describe("editStep without a plan", () => {
  it("is the newest work step at or before the edit that lists it, numbered among the current steps", () => {
    const cause = step("cause", { at: T, events: [5] });
    const verify = step("verify", { at: T + 100, events: [5] });
    const progress = step("progress", { at: T + 200, text: "Handle the month key", events: [5] });
    const next = step("next", { at: T + 900, events: [5] });
    expect(editStep([cause, verify, progress, next], edit(5, T + 300), textOf)).toEqual({
      number: 3,
      text: "Handle the month key",
      kind: null,
    });
  });

  it("is the earliest work step after the edit when none came before it", () => {
    const early = step("verify", { at: T });
    const later = step("fixed", { at: T + 500, text: "Fixed the sort", events: [5] });
    const latest = step("next", { at: T + 900, events: [5] });
    expect(editStep([early, later, latest], edit(5, T + 100), textOf)).toEqual({
      number: 2,
      text: "Fixed the sort",
      kind: null,
    });
  });

  it("never answers with a check or the closing line", () => {
    const verify = step("verify", { events: [5] });
    const done = step("done", { events: [5] });
    expect(editStep([verify, done], edit(5, T + 99_999), textOf)).toBeUndefined();
  });

  it("answers nothing for an edit no step lists, an edit before any episode, or no steps", () => {
    expect(
      editStep([step("progress", { events: [1] })], edit(2, T + 9999), textOf),
    ).toBeUndefined();
    expect(editStep([], edit(2, T), textOf)).toBeUndefined();
    expect(
      editStep([step("progress", { events: [2] })], { episode: null, event: 2, at: T }, textOf),
    ).toBeUndefined();
  });

  it("does not count a replaced step, and takes the words from textOf (a coded step in Korean)", () => {
    const old = step("progress", { at: T, events: [5] });
    const coded = step("progress", {
      at: T + 10,
      events: [5],
      supersedes: old.id,
      textCode: { code: "steps.rule.x", args: {}, text: "English" },
    });
    const found = editStep([old, coded], edit(5, T + 20), (s) =>
      s.textCode ? "한국어 문장" : s.text,
    );
    expect(found).toEqual({ number: 1, text: "한국어 문장", kind: null });
  });

  it("never answers with what the agent looked through before the edit", () => {
    const looked = step("progress", {
      at: T,
      text: "Looking through src (3 files)",
      provenance: "inference",
      source: "rule:investigating",
      kindBy: "lemon",
      events: [2, 3, 4, 5],
    });
    expect(editStep([looked], edit(5, T + 100), textOf)).toBeUndefined();
    const said = step("progress", { at: T - 100, text: "Round every amount", events: [5] });
    expect(editStep([said, looked], edit(5, T + 100), textOf)?.text).toBe("Round every amount");
  });

  it("never answers with a Not verified inference, even one an earlier host stored with the edit", () => {
    // `Not verified: no check ran after the last edit` is a `next` step of the rule `unverified`;
    // hosts before G8-FACTPOL-1 listed the edit in it. A Run agent's episode where it is the only
    // step that lists the edit names no step (the Changes row is not `Step 1: Not verified`, its
    // chip says the Run's check), and one with a work step names the work step.
    const unverified = (events: number[]) =>
      step("next", {
        at: T + 5000,
        text: "Not verified: no check ran after the last edit",
        textCode: { code: "steps.unverified", args: {}, text: "Not verified" },
        provenance: "inference",
        source: "rule:unverified",
        kindBy: "lemon",
        events,
      });
    expect(editStep([unverified([5])], edit(5, T + 100), textOf)).toBeUndefined();
    const work = step("progress", {
      at: T + 200,
      text: "Changing src (2 files)",
      provenance: "inference",
      source: "rule:editing-module",
      kindBy: "lemon",
      events: [4, 5],
    });
    expect(editStep([work, unverified([5])], edit(5, T + 100), textOf)).toEqual({
      number: 1,
      text: "Changing src (2 files)",
      kind: null,
    });
    // As this host stores it, it lists no edit at all.
    expect(editStep([unverified([])], edit(5, T + 100), textOf)).toBeUndefined();
    // With a plan, the kind beside the plan step is not `next` from it either.
    const plan = step("plan", { at: T, items: [item("Parse both formats", "in_progress")] });
    expect(editStep([plan, unverified([5])], edit(5, T + 100), textOf)).toEqual({
      number: 1,
      text: "Parse both formats",
      kind: null,
    });
  });

  it("writes a step's text on one line", () => {
    const wrapped = step("progress", { events: [1], text: "Add\n  the   limit" });
    expect(editStep([wrapped], edit(1, T + 99_999), textOf)?.text).toBe("Add the limit");
  });
});
