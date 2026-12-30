// The clips of the day by the rule of docs/canvas-timeline.md section 13.
import { describe, expect, it } from "vitest";
import type { AppRequest, Call, Project } from "../../../shared/app.ts";
import type { Plan, PlanStep } from "../../../shared/plan.ts";
import { clockTime } from "../../kit/time.ts";
import { dayOf, isOfToday, type Known } from "./today.ts";

/** A time of this day; an hour below 0 is of the day before. */
const at = (hour: number, minute = 0) => new Date(2026, 4, 12, hour, minute).getTime();
const NOW = at(14, 30);

const A = "claude-code/a";
const B = "codex/b";

const call = (id: string, more: Partial<Call> = {}): Call =>
  ({
    ...{ id, project: "p", agent: id.split("/")[0], title: `Title of ${id}`, state: "idle" },
    ...{ called: at(9, 30), ended: null },
    ...more,
  }) as Call;
const step = (id: string, more: Partial<PlanStep>): PlanStep =>
  ({
    ...{ id, feature: "f", name: `Step ${id}`, state: "done", owners: [A], order: 0 },
    ...{ started: null, ended: null, reason: null },
    ...more,
  }) as PlanStep;
const plan = (steps: PlanStep[]): Plan =>
  ({
    title: "Plan",
    features: [
      { id: "f", name: "Feature F" },
      { id: "g", name: "Feature G" },
    ],
    steps: steps.map((one, order) => ({ ...one, order })),
    percent: { value: 50 },
  }) as Plan;
const asks = (more: Partial<AppRequest>): AppRequest =>
  ({
    id: "r",
    project: "p",
    call: null,
    step: null,
    at: at(14),
    state: "open",
    ...more,
  }) as AppRequest;
const project = (id: string): Project => ({ id, name: id }) as Project;

const day = (known: Partial<Known>) =>
  dayOf({
    projects: [project("p")],
    calls: [call(A)],
    requests: [],
    plans: {},
    now: NOW,
    ...known,
  });
/** The rows as `<who>: <name> <from>-<to>, …`, and `!<time>` for the end in yellow. */
const rows = (known: Partial<Known>) =>
  day(known).projects.flatMap(({ rows }) =>
    rows.map(({ call, clips, waits }) =>
      [
        `${call.id.split("/")[1]}:`,
        ...clips.map(({ name, from, to }) => `${name} ${clockTime(from)}-${clockTime(to)}`),
        ...(waits === null ? [] : [`!${clockTime(waits)}`]),
      ].join(" "),
    ),
  );
const steps = (...all: PlanStep[]) => ({ plans: { p: plan(all) } });

describe("the clips of a conversation", () => {
  it("go from the start of a step to its end, or to now", () => {
    expect(
      rows(
        steps(
          step("a", { started: at(10), ended: at(11) }),
          step("b", { feature: "g", state: "doing", started: at(13) }),
        ),
      ),
    ).toEqual(["a: Feature F 10:00-11:00 Feature G 13:00-14:30"]);
  });

  it("are one clip for steps of one feature without a pause", () => {
    expect(
      rows(
        steps(
          step("a", { started: at(10), ended: at(11) }),
          step("b", { started: at(11, 1), ended: at(12) }),
          step("c", { started: at(12, 10), ended: at(13) }),
        ),
      ),
    ).toEqual(["a: Feature F 10:00-12:00 Feature F 12:10-13:00"]);
  });

  it("are two clips when another feature comes between", () => {
    expect(
      rows(
        steps(
          step("a", { started: at(10), ended: at(12) }),
          step("b", { feature: "g", started: at(11), ended: at(11, 1) }),
        ),
      ),
    ).toEqual(["a: Feature F 10:00-11:00 Feature G 11:00-11:01 Feature F 11:01-12:00"]);
  });

  it("show of two steps that began together the one that was over first", () => {
    const together = (first: number, second: number) =>
      rows(
        steps(
          step("a", { started: at(10), ended: at(first) }),
          step("b", { feature: "g", started: at(10), ended: at(second) }),
        ),
      );
    expect(together(11, 12)).toEqual(["a: Feature F 10:00-11:00 Feature G 11:00-12:00"]);
    expect(together(12, 11)).toEqual(["a: Feature G 10:00-11:00 Feature F 11:00-12:00"]);
    expect(together(11, 11)).toEqual(["a: Feature F 10:00-11:00"]);
  });

  it("stand still where the conversation ended", () => {
    const ended = { at: at(12), how: "closed" } as const;
    expect(
      rows({
        calls: [call(A, { state: "ended", ended })],
        ...steps(step("a", { state: "doing", started: at(10) })),
      }),
    ).toEqual(["a: Feature F 10:00-12:00"]);
  });

  it("end with a step that was dropped", () => {
    const reason = { text: "", at: at(11), kind: "dropped" } as unknown as PlanStep["reason"];
    expect(rows(steps(step("a", { state: "dropped", started: at(10), reason })))).toEqual([
      "a: Feature F 10:00-11:00",
    ]);
  });

  it("are the time since the call, with the title, for a conversation without a step", () => {
    const ended = { at: at(12), how: "closed" } as const;
    expect(rows({})).toEqual([`a: Title of ${A} 09:30-14:30`]);
    expect(rows({ calls: [call(A, { state: "ended", ended })] })).toEqual([
      `a: Title of ${A} 09:30-12:00`,
    ]);
    // Nobody saw when a step began that came as begun.
    expect(rows(steps(step("a", {})))).toEqual([`a: Title of ${A} 09:30-14:30`]);
  });

  it("stand in the row of each conversation that worked on a step", () => {
    const calls = [call(A), call(B)];
    const both = steps(step("a", { owners: [B, A], started: at(10), ended: at(11) }));
    expect(rows({ calls, ...both })).toEqual([
      "a: Feature F 10:00-11:00",
      "b: Feature F 10:00-11:00",
    ]);
  });
});

describe("a step that waits for the person", () => {
  const working = step("a", { owners: [B, A], state: "doing", started: at(13) });
  const calls = [call(A, { state: "waiting" }), call(B, { state: "waiting" })];

  it("ends in yellow in the row of the conversation that asked", () => {
    const requests = [asks({ call: A, step: "a" })];
    expect(rows({ calls, requests, ...steps(working) })).toEqual([
      "a: Feature F 13:00-14:00 !14:00",
      "b: Feature F 13:00-14:00",
    ]);
  });

  it("does so with the conversation that worked on it first when the request names none", () => {
    expect(rows({ calls, requests: [asks({ step: "a" })], ...steps(working) })).toEqual([
      "a: Feature F 13:00-14:00",
      "b: Feature F 13:00-14:00 !14:00",
    ]);
  });

  it("has only the yellow when the conversation asked as it began", () => {
    const requests = [asks({ call: A, step: "a", at: at(13) })];
    expect(rows({ calls: [calls[0]!], requests, ...steps(working) })).toEqual(["a: !13:00"]);
  });

  it("waits since the oldest request, and not for one the agent works on without", () => {
    const early = asks({ id: "early", call: A, at: at(13, 30) });
    expect(rows({ calls: [calls[0]!], requests: [early, asks({ call: A })] })).toEqual([
      `a: Title of ${A} 09:30-13:30 !13:30`,
    ]);
    expect(rows({ requests: [asks({ call: A, goesOn: true })] })).toEqual([
      `a: Title of ${A} 09:30-14:30`,
    ]);
    expect(day({ requests: [asks({ goesOn: true })] }).projects[0]!.requests).toEqual([]);
  });
});

describe("what is of today", () => {
  const old = { called: at(-20) };

  it("leaves out a project in which nobody worked today", () => {
    const { projects } = day({ projects: [project("p"), project("q")] });
    expect(projects.map((one) => one.project.id)).toEqual(["p"]);
    expect(rows({ calls: [call(A, old)] })).toEqual([]);
  });

  it("does not know when a step was worked on that was left open on another day", () => {
    const open = steps(step("a", { state: "doing", started: at(-10) }));
    expect(rows({ calls: [call(A, old)], ...open })).toEqual([]);
    // Unless its conversation works now. It is seen from the left edge of the scale.
    expect(rows({ calls: [call(A, { ...old, state: "working" })], ...open })).toEqual([
      "a: Feature F 09:00-14:30",
    ]);
  });

  it("has nothing of the day before, also when two steps are open since then", () => {
    const calls = [call(A, { ...old, state: "working" })];
    const open = steps(
      step("a", { state: "doing", started: at(-3) }),
      step("b", { feature: "g", state: "doing", started: at(-2) }),
    );
    expect(rows({ calls, ...open })).toEqual(["a: Feature G 09:00-14:30"]);
    expect(clockTime(day({ calls, ...open }).from)).toBe("09:00");
  });

  it("asks for no plan that cannot be of today", () => {
    const gone = (when: number) => call(A, { ended: { at: when, how: "closed" } });
    expect([call(A), gone(at(1)), gone(at(-1))].map((one) => isOfToday(one, NOW))).toEqual([
      true,
      true,
      false,
    ]);
  });
});

describe("the scale", () => {
  const ends = (known: Partial<Known>) => {
    const { from, to } = day(known);
    return [clockTime(from), clockTime(to)];
  };

  it("goes from nine to an hour after now", () => {
    expect(ends({})).toEqual(["09:00", "15:30"]);
    expect(ends({ calls: [] })).toEqual(["09:00", "15:30"]);
  });

  it("begins at the full hour before the first thing of the day when that is earlier", () => {
    expect(ends(steps(step("a", { started: at(6, 40), ended: at(7) })))).toEqual([
      "06:00",
      "15:30",
    ]);
    expect(ends({ calls: [call(A, { called: at(8, 5) })] })).toEqual(["08:00", "15:30"]);
    // What began on another day does not move it.
    const late = steps(step("a", { started: at(-1), ended: at(10) }));
    expect(ends(late)).toEqual(["09:00", "15:30"]);
    expect(rows(late)).toEqual(["a: Feature F 09:00-10:00"]);
  });
});

it("puts who works first, then who called first, then the order of the plan", () => {
  const calls = [
    call("codex/idle", { called: at(9) }),
    call("codex/second", { called: at(10), state: "working" }),
    call("cursor/first", { called: at(10), state: "working" }),
    call("cursor/open", { called: at(9, 50) }),
  ];
  const own = (id: string, owner: string, more: Partial<PlanStep> = {}) =>
    step(id, { owners: [owner], started: at(11), ended: at(12), ...more });
  const known = steps(
    own("a", "cursor/first"),
    own("b", "codex/second"),
    own("c", "cursor/open", { state: "doing", ended: null }),
    own("d", "codex/idle"),
  );
  expect(rows({ calls, ...known }).map((row) => row.split(":")[0])).toEqual([
    ...["open", "first", "second", "idle"],
  ]);
});
