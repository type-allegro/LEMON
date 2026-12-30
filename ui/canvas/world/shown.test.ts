// What the blocks say (docs/canvas-timeline.md section 12): the second line, what is asked, and the
// two answers of a conflict. Nothing is said that the host did not say.
import { describe, expect, it } from "vitest";
import type { AppRequest } from "../../../shared/app.ts";
import { sceneNow } from "../../scene/scene.ts";
import { A, asks, did, madeStep, min, nas, told, waited } from "../../scene/testing.ts";
import { byStep } from "../../scene/forecast.ts";
import { waitsOf } from "../../scene/then.ts";
import type { SceneRequest, SceneStep } from "../../scene/types.ts";
import { lastOf } from "./deeds.ts";
import { conflictOf, fitting, heldBy, linesOf, shownOf } from "./shown.ts";
import { deed } from "./testing.ts";

const shownAt = (of: ReturnType<typeof told>, minute: number) =>
  shownOf(sceneNow(of, min(minute)), byStep(waitsOf(of)))!;
const lines = (step: Partial<SceneStep>, minutes?: number, more: Partial<Asked> = {}) =>
  linesOf(
    {
      ...{ look: "todo", now: null, since: null, ended: null, undone: null, limit: null },
      ...step,
    } as SceneStep,
    minutes,
    more.last,
    more.request ?? null,
    "main",
  );
interface Asked {
  last: { edit: null; check: ReturnType<typeof deed> };
  request: AppRequest;
}
const tool = (title: string, changes: string | null = null): AppRequest => {
  const said = (code: string) => ({ code, args: {}, text: code });
  return asks("r", "a", 0, {
    ...{ kind: "tool", title: said(title) },
    detail: {
      ...{ kind: "tool", what: "command", name: "Bash", command: "x", cwd: null, files: [] },
      ...{
        diff: null,
        input: null,
        reason: null,
        connects: null,
        undo: null,
        risk: [],
        rule: null,
      },
      changes: changes === null ? null : said(changes),
    },
  });
};

describe("the minutes of a step", () => {
  it("are those it was worked on, without the time the person was asked", () => {
    const all = told([did("a", 0, null)], { events: [waited(1, "a", 2, 5)] });
    expect(shownAt(all, 10.9).minutes).toEqual({ a: 7 });
  });

  it("are those it waits while it waits", () => {
    const all = told([did("a", 0, null)], { requests: [asks("r", "a", 6)] });
    expect(shownAt(all, 10).minutes).toEqual({ a: 4 });
  });

  it("go no further than what was read of a paired computer that is away", () => {
    const places = { [A]: nas(6) };
    const worked = told([did("a", 0, null)], { events: [waited(1, "a", 2, 5)], places });
    expect(shownAt(worked, 60).minutes).toEqual({ a: 3 });
    const asked = told([did("a", 0, null)], { requests: [asks("r", "a", 4)], places });
    expect(shownAt(asked, 60).minutes).toEqual({ a: 2 });
  });

  it("are not there for a step nobody began, and there is nothing without a plan", () => {
    expect(shownAt(told([madeStep("a")]), 10).minutes).toEqual({});
    expect(shownOf(null, new Map())).toBeNull();
  });
});

describe("that the plan changed", () => {
  it("is said for twenty minutes", () => {
    const reason = { kind: "added" as const, text: "why", at: min(10), conversation: A };
    const all = told([did("a", 0, 5), madeStep("b", { reason })]);
    expect(shownAt(all, 29).changed).toBe(min(10));
    expect(shownAt(all, 31).changed).toBeNull();
  });
});

describe("the second line", () => {
  it("says what is done and for how long, then one of the two", () => {
    expect(lines({ look: "doing", now: "comparing" }, 4)).toEqual([
      ...["comparing, 4 min", "comparing", "4 min"],
    ]);
    expect(lines({ look: "doing", now: "comparing" }, 0)).toEqual(["comparing", "just now"]);
    expect(lines({ look: "doing" }, 0)).toEqual(["just now"]);
    expect(lines({ look: "doing" })).toEqual([]);
  });

  it("says when a step was done, and how many tests its last check passed", () => {
    const check = (ok: boolean) => ({
      last: { edit: null, check: deed(1, "check", { ok, tests: { passed: 52, total: 53 } }) },
    });
    const done = { look: "done" as const, ended: min(3) };
    expect(lines(done, undefined, check(true))).toHaveLength(2);
    expect(lines(done, undefined, check(true))[0]).toMatch(/^\d\d:\d\d, 52 passed$/);
    expect(lines(done, undefined, check(false))).toHaveLength(1);
    expect(lines({ look: "done" })).toEqual([]);
  });

  it("says since when a step is stopped, where somebody saw it", () => {
    expect(lines({ look: "stopped", since: min(3) })[0]).toMatch(/^Stopped at \d\d:\d\d$/);
    expect(lines({ look: "stopped" })).toEqual([]);
  });

  it("says that an undo set a step back, with the time where there is room, and nothing of one to do", () => {
    const said = lines({ look: "todo", undone: min(3) });
    expect(said.map((line) => line.replace(/\d\d:\d\d/, "0:00"))).toEqual([
      ...["Undone 0:00, to do again", "Undone, to do again", "Undone 0:00", "Undone"],
    ]);
    expect(lines({ look: "todo", undone: null })).toEqual([]);
    // Nobody works on it at a usage limit, whatever its agent said last.
    expect(lines({ look: "doing", now: "reading", limit: min(1) }, 5)).toEqual([
      "Usage limit reached",
      "Usage limit",
    ]);
  });

  it("says what is asked in few words", () => {
    const asked = (request: AppRequest) => lines({ look: "waiting" }, 1, { request });
    expect(asked(tool("ask.title.install"))).toEqual(["Install request"]);
    expect(asked(tool("ask.title.run", "approval.does.delete.one"))).toEqual(["Delete request"]);
    expect(asked(tool("ask.title.run"))).toEqual(["Asks to run a command"]);
    expect(asked({ ...tool("ask.title.install"), where: "terminal" })[0]).toMatch(/^Asking in /);
  });

  it("is the longest that has room, and the shortest where none has", () => {
    const width = (text: string) => text.length;
    expect(fitting(["12345", "123"], 5, width)).toBe("12345");
    expect(fitting(["12345", "123"], 4, width)).toBe("123");
    expect(fitting(["12345", "123"], 2, width)).toBe("123");
    expect(fitting([], 2, width)).toBeNull();
  });
});

describe("two answers", () => {
  const between = (...answers: (string | null)[]) => {
    const request = asks("r", "a", 0, {
      ...{ kind: "conflict", title: { code: "x", args: { input: "03/04" }, text: "" } },
      detail: {
        ...{ kind: "conflict", run: "run", path: "a.ts", checks: null },
        sides: answers.map((answer, i) => ({
          ...{ agent: "ab"[i]!, tools: ["codex"], answer, says: null },
        })),
      },
    });
    return conflictOf({ request } as SceneRequest)!;
  };
  const said = (...answers: (string | null)[]) =>
    between(...answers).answers.map(({ answer }) => answer);

  it("that are days of one year are said without it", () => {
    expect(said("2026-04-03", "2026-03-04")).toEqual(["April 3", "March 4"]);
    expect(between("2026-04-03", "2026-03-04").input).toBe("03/04");
  });

  it("are said as they are otherwise", () => {
    expect(said("2026-04-03", "2025-04-03")).toEqual(["2026-04-03", "2025-04-03"]);
    expect(said("12.40", null)).toEqual(["12.40", null]);
    expect(said("2026-04-03", "1")).toEqual(["2026-04-03", "1"]);
  });

  it("are only those of a conflict", () => {
    expect(conflictOf({ request: tool("x") } as SceneRequest)).toBeNull();
    expect(conflictOf(undefined)).toBeNull();
  });
});

describe("the steps a request holds", () => {
  it("are its own and those that wait for it, for the one the pointer is on", () => {
    const of = (id: string, step: string | null, blocks: string[]) =>
      ({ id, step, blocks }) as unknown as SceneRequest;
    const all = [of("r", "a", ["b", "c"]), of("q", null, [])];
    expect([...heldBy(all, "r")]).toEqual(["a", "b", "c"]);
    expect([...heldBy(all, "q")]).toEqual([]);
    expect([...heldBy(all, null)]).toEqual([]);
  });
});

describe("what was done last", () => {
  it("is the last edit that changed lines and the last check that is over", () => {
    const edit = (id: number, more = {}) =>
      deed(id, "edit", { files: ["a"], lines: { added: 1, removed: 0 }, ...more });
    const last = lastOf([
      ...[edit(1), edit(2), edit(3, { lines: null }), edit(4, { denied: true })],
      ...[deed(5, "check", { ok: false }), deed(6, "check", { ok: null })],
      ...[edit(7, { step: null }), edit(8, { step: "b" })],
    ]);
    expect(last.get("a")?.edit?.id).toBe(2);
    expect(last.get("a")?.check?.id).toBe(5);
    expect(last.get("b")).toEqual({ edit: expect.objectContaining({ id: 8 }), check: null });
  });
});
