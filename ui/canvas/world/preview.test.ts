// What a block shows of its work (docs/canvas-timeline.md section 12): the lines that were changed
// last, three at most, and the first test that failed.
import { describe, expect, it } from "vitest";
import type { ChangeFileDetail } from "../../../shared/changes.ts";
import type { SceneStep } from "../../scene/types.ts";
import { call } from "../../state/testing.ts";
import { linesChanged, linesOfFile, testFailed, wantedOf } from "./preview.ts";
import { deed } from "./testing.ts";

const texts = (preview: ReturnType<typeof linesChanged>) =>
  preview?.lines.map(({ text, isGone }) => (isGone ? "-" : "+") + text);
const file = (...lines: string[]) => `${lines.join("\n")}\n`;

describe("the lines", () => {
  it("are those of the last place that changed", () => {
    const before = file("one", "two", "three", "four");
    expect(texts(linesChanged(before, file("ONE", "two", "three", "four", "five")))).toEqual([
      "+five",
    ]);
    expect(texts(linesChanged(before, file("one", "2", "three", "four")))).toEqual(["-two", "+2"]);
  });

  it("are three at most, without empty ones and without the space all begin with", () => {
    const added = ["  if (a) {", "    b();", "", "  }", "  c();", "  d();"];
    expect(texts(linesChanged("", file(...added)))).toEqual(["+}", "+c();", "+d();"]);
    const inside = ["if (a) {", "  b();", "", "  c();", "}"];
    expect(texts(linesChanged("", file(...inside)))).toEqual(["+  b();", "+  c();", "+}"]);
  });

  it("are not there where nothing changed", () => {
    expect(linesChanged("a\n", "a\n")).toBeNull();
    expect(linesChanged("a\n", "a\n\n")).toBeNull();
  });

  it("are those of the agent in a Run, and of the result without one", () => {
    const detail = {
      ...{ baseText: "a\n", headText: "a\nboth\n" },
      run: { parts: [{ tool: "codex", headText: "a\nmine\n" }] },
    } as unknown as ChangeFileDetail;
    expect(texts(linesOfFile(detail, "codex"))).toEqual(["+mine"]);
    expect(texts(linesOfFile(detail, null))).toEqual(["+both"]);
    expect(linesOfFile({ ...detail, baseText: null, headText: null }, null)).toBeNull();
  });
});

describe("a test that failed", () => {
  it("has its name and what its runner wrote", () => {
    const test = { path: "a.test.ts", title: "adds", lines: ["adds", "", "  1 !== 2", "    at x"] };
    expect(texts(testFailed({ event: 1, at: 1, tests: [test] }))).toEqual([
      ...["+adds", "+1 !== 2", "+  at x"],
    ]);
    const nameless = { path: "a.test.ts", title: null, lines: [] };
    expect(texts(testFailed({ event: 1, at: 1, tests: [nameless] }))).toEqual(["+a.test.ts"]);
    expect(testFailed(null)).toBeNull();
  });
});

describe("what is asked for", () => {
  const step = (look: SceneStep["look"]) =>
    ({ id: "a", look, calls: ["codex/a"] }) as unknown as SceneStep;
  const edit = deed(3, "edit", { at: 70, files: ["a.ts"], lines: { added: 1, removed: 0 } });
  const check = (ok: boolean) => deed(4, "check", { ok });

  it("is what the last edit of a step that is being done did", () => {
    expect(wantedOf(step("doing"), { edit, check: null }, [call("codex/a")])).toEqual({
      ...{ step: "a", path: "a.ts", failed: null },
      lines: { scope: { task: "step:a", since: 70 }, agent: null, edit: 3 },
    });
  });

  it("is the version of the agent for work in a copy", () => {
    const own = { ...edit, call: "codex/a" };
    const wanted = wantedOf(step("doing"), { edit: own, check: null }, [
      call("codex/a", { run: "run" }),
    ]);
    expect(wanted?.lines).toEqual({ scope: { run: "run" }, agent: "codex", edit: 3 });
  });

  it("is the test that failed until a check passes, also when nobody works on the step", () => {
    expect(wantedOf(step("done"), { edit, check: check(false) }, [])).toMatchObject({
      ...{ failed: 4, lines: null },
    });
    expect(wantedOf(step("done"), { edit, check: check(true) }, [])).toBeNull();
    expect(wantedOf(step("doing"), { edit, check: check(false) }, [])?.failed).toBe(4);
  });

  it("is nothing for a step that nobody edited, or that is to do or dropped", () => {
    expect(wantedOf(step("doing"), undefined, [])).toBeNull();
    expect(wantedOf(step("doing"), { edit: null, check: check(false) }, [])).toBeNull();
    for (const look of ["todo", "dropped"] as const)
      expect(wantedOf(step(look), { edit, check: check(false) }, [])).toBeNull();
  });
});
