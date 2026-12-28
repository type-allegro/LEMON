// What a block says while its step waits (docs/desktop.md 11.2).
import { afterEach, beforeEach, expect, it } from "vitest";
import type { AppRequest, QuestionDetail, ToolDetail } from "../../shared/app.ts";
import type { Coded } from "../../shared/journal.ts";
import { setLanguage } from "../l10n/index.ts";
import { request } from "../state/testing.ts";
import { asksFor } from "./asks.ts";

beforeEach(() => setLanguage("en"));
afterEach(() => setLanguage("en"));

const both = (one: AppRequest, branch: string | null = null) =>
  (["en", "ko"] as const).map((language) => {
    setLanguage(language);
    return asksFor(one, branch);
  });
const coded = (code: string, args: Coded["args"] = {}): Coded => ({ code, args, text: code });
const questions = (count: number, change: Partial<AppRequest> = {}) =>
  request("r", {
    detail: {
      kind: "question",
      questions: Array.from({ length: count }, (_, i): QuestionDetail["questions"][number] => ({
        ...{ text: `${i}?`, header: null, options: [], several: false },
      })),
      why: null,
    },
    ...change,
  });
const tool = (detail: Partial<ToolDetail>, change: Partial<AppRequest> = {}) =>
  request("r", {
    ...{ kind: "tool", via: "approval", title: coded("ask.title.run") },
    detail: {
      ...{ kind: "tool", what: "command", name: "Bash", command: "x", cwd: null, files: [] },
      ...{ diff: null, input: {}, reason: null, connects: null, changes: null, undo: null },
      ...{ risk: [], rule: null, ...detail },
    },
    ...change,
  });
const apply = request("r", {
  ...{ kind: "apply", via: "run" },
  detail: {
    ...{ kind: "apply", run: "run-1", files: [], checks: null, changed: false },
    ...{ blocked: null, shared: [] },
  },
});

it("counts the questions of one card", () => {
  expect(both(questions(1))).toEqual(["Asks a question", "한 가지를 묻는 중"]);
  expect(both(questions(3))).toEqual(["Asks three questions", "세 가지를 묻는 중"]);
  expect(both(questions(12))).toEqual(["Asks 12 questions", "12가지를 묻는 중"]);
  // The host could not read what is asked.
  expect(both(questions(0))[0]).toBe("Asks a question");
});

it("names the agent that alone can take the answer, whatever is asked", () => {
  const there: Partial<AppRequest> = { where: "terminal", can: [] };
  expect(both(questions(2, there))).toEqual(["Asking in Codex", "Codex에서 묻는 중"]);
  expect(both(tool({}, { ...there, agent: "cursor" }))[0]).toBe("Asking in Cursor");
  expect(both(tool({}, { where: "both" }))[0]).toBe("Asks to run a command");
});

it("says that a command deletes, and a folder only when the host found one", () => {
  const folder = coded("approval.does.delete.folder", { path: "dist" });
  const file = coded("approval.does.delete.one", { path: "old.mjs" });
  const change = coded("ask.changes.one", { path: "a.mjs" });
  const two = (first: Coded, second: Coded) => coded("ask.changes.both", { first, second });
  expect(both(tool({ changes: folder }))).toEqual(["Asks to delete a folder", "폴더 삭제 요청"]);
  expect(both(tool({ changes: file }))).toEqual(["Asks to delete files", "파일 삭제 요청"]);
  expect(both(tool({ changes: two(change, folder) }))[0]).toBe("Asks to delete a folder");
  expect(both(tool({ changes: two(file, change) }))[0]).toBe("Asks to delete files");
  expect(both(tool({ changes: change }))[0]).toBe("Asks to run a command");
});

it("names the branch a result goes to", () => {
  expect(both(apply, "main")).toEqual(["Asks to apply to main", "main 적용 요청"]);
  expect(both(apply)).toEqual(["Asks to apply the changes", "변경 적용 요청"]);
});
