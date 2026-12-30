import { beforeEach, describe, expect, it } from "vitest";
import type { AppRequest } from "../../../shared/app.ts";
import type { CodeRun } from "../../../shared/coderun.ts";
import { setLanguage, t } from "../../l10n/index.ts";
import { restText } from "./calc.ts";
import { doneOf, isNewOf, leaves, withDone, type ApplyRequest, type Approved } from "./done.ts";

const requestOf = (run: string, more: Partial<ApplyRequest["detail"]> = {}): ApplyRequest =>
  ({
    ...{ id: run, project: "p", kind: "apply", call: null, state: "open", at: 1 },
    detail: { kind: "apply", run, files: [], ...more },
  }) as unknown as ApplyRequest;
const approvedOf = (id: string, successor: string | null, more: Partial<Approved>): Approved =>
  ({
    ...{ files: [], episode: 1, run: { id, successor, applied: { at: 50 } } as CodeRun },
    ...more,
  }) as Approved;
const CALLS = [
  { id: "codex/a", run: "a" },
  { id: "codex/b", run: "b" },
  { id: "codex/c", run: null },
] as const;

const first = doneOf(
  requestOf("a"),
  approvedOf("a", "b", { files: ["one.ts"], rest: ["two.ts", "three.ts"] }),
  CALLS,
);

describe("what an approval says of a work", () => {
  it("has the files that were applied, the Run of the rest and the conversations of both", () => {
    expect(first).toMatchObject({ run: "a", rest: "b", files: ["one.ts"], isPart: true, at: 50 });
    expect(first.calls).toEqual(["codex/a", "codex/b"]);
    expect(first.moved).toEqual([]);
  });

  it("has all files of the work once the rest is applied, on one card", () => {
    const rest = { of: "a", applied: ["one.ts"], files: ["two.ts", "three.ts"] };
    const second = doneOf(
      requestOf("b", { rest }),
      approvedOf("b", null, { files: ["two.ts", "three.ts"] }),
      CALLS,
    );
    expect(second).toMatchObject({ files: ["one.ts", "two.ts", "three.ts"], isPart: false });
    const other = doneOf(requestOf("x"), approvedOf("x", null, { files: ["x.ts"] }), CALLS);
    const next = withDone([other, first], second);
    expect(next.map(({ run }) => run)).toEqual(["b", "x"]);
    // The card that went has said that its request was applied: no row says it again.
    expect(leaves({ done: [other, first], said: ["old"] }, next).said).toEqual(["old", "a"]);
  });
});

describe("a request of the same work", () => {
  const ask = (more: Partial<AppRequest>) =>
    ({ ...requestOf("n"), at: 60, ...more }) as unknown as AppRequest;

  it("takes the place of what was applied, and its own rest does not", () => {
    const rest = { of: "a", applied: ["one.ts"], files: ["two.ts"] };
    expect(isNewOf(first, { ...requestOf("b", { rest }), at: 60 })).toBe(false);
    expect(isNewOf(first, ask({ call: "codex/a", detail: { kind: "tool" } as never }))).toBe(true);
    expect(isNewOf(first, ask({ call: "codex/b", detail: { kind: "plan" } as never }))).toBe(true);
    expect(isNewOf(first, ask({ detail: { kind: "conflict", run: "b" } as never }))).toBe(true);
  });

  it("is none of other work, none from before, none that is over", () => {
    const tool = { kind: "tool" } as never;
    expect(isNewOf(first, ask({ call: "codex/c", detail: tool }))).toBe(false);
    expect(isNewOf(first, ask({ call: null, detail: tool }))).toBe(false);
    expect(isNewOf(first, ask({ call: "codex/a", detail: tool, at: 40 }))).toBe(false);
    expect(isNewOf(first, ask({ call: "codex/a", detail: tool, state: "ended" }))).toBe(false);
    expect(isNewOf(first, ask({ detail: { kind: "apply", run: "x" } as never }))).toBe(false);
  });
});

describe("the words of a rest", () => {
  beforeEach(() => setLanguage("en"));
  const both = (say: () => string): string[] =>
    (["en", "ko"] as const).map((language) => {
      setLanguage(language);
      return say();
    });

  it("count the files that wait", () => {
    const waits = (count: number) => both(() => restText({ state: "waits", count, at: null }));
    expect(waits(1)).toEqual([
      "1 file is waiting as “Apply the rest”",
      "파일 1개가 “나머지 적용” 요청으로 남아 있습니다",
    ]);
    expect(waits(3)).toEqual([
      "3 files are waiting as “Apply the rest”",
      "파일 3개가 “나머지 적용” 요청으로 남아 있습니다",
    ]);
  });

  it("count the files that were applied or discarded, with the time", () => {
    const at = Date.now();
    const over = (state: "applied" | "discarded", count: number) =>
      both(() => restText({ state, count, at })).map((text) =>
        text.replace(/(오전|오후)?\s?\d{1,2}:\d\d/, " 0:00").replace(/\s+/g, " "),
      );
    expect(over("applied", 1)).toEqual([
      "1 file of the rest was applied at 0:00",
      "나머지 파일 1개를 0:00에 적용했습니다",
    ]);
    expect(over("discarded", 2)).toEqual([
      "2 files of the rest were discarded at 0:00",
      "나머지 파일 2개를 0:00에 버렸습니다",
    ]);
  });

  it("count in the sentence before the approval, in the question and in what was applied before", () => {
    const files = "a.ts";
    expect(both(() => t("apply.page.left", { count: 1, files }))).toEqual([
      "Left out: a.ts. It waits as “Apply the rest”.",
      "제외한 파일: a.ts. “나머지 적용” 요청으로 남습니다.",
    ]);
    expect(t("apply.page.left", { count: 2, files })).toBe(
      "제외한 파일: a.ts. “나머지 적용” 요청으로 남습니다.",
    );
    expect(both(() => t("apply.rest.discard.ask", { count: 1 }))[0]).toBe(
      "The 1 file that is left goes away. What was applied stays.",
    );
    expect(both(() => t("apply.rest.before", { count: 1 }))).toEqual([
      "1 file was applied before",
      "먼저 적용한 파일 1개",
    ]);
    expect(both(() => t("apply.moved", { count: 1 }))).toEqual([
      "1 folder stood in the way. It has a new name:",
      "자리에 있던 폴더 1개의 이름을 변경했습니다:",
    ]);
  });
});
