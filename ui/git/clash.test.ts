import { expect, it } from "vitest";
import { clashOf, wordsOf } from "./clash.ts";

const problem = (code: string | null, args = {}) => ({
  ...{ kind: "conflict", message: "They conflict.", code, args },
});

it("takes a conflict from the refusal that tells of one, and from no other", () => {
  const args = { branch: "origin/main", into: "main", paths: "a.ts, b.ts" };
  expect(clashOf(problem("branch.refused.conflicts", args))).toEqual({
    ...{ branch: "origin/main", into: "main", files: ["a.ts, b.ts"] },
  });
  expect(clashOf(problem("branch.refused.moved", args))).toBeNull();
  expect(clashOf(problem(null))).toBeNull();
  expect(clashOf(null)).toBeNull();
});

it("names a hundred files in the words of a task and counts the others", () => {
  const files = Array.from({ length: 103 }, (_, i) => `src/${i}.ts`);
  const lines = wordsOf({ branch: "topic", into: "main", files }).split("\n");
  expect(lines[0]).toBe("Merge topic into main and resolve the conflicts.");
  expect(lines.filter((line) => line.startsWith("- "))).toHaveLength(100);
  expect(lines.at(-1)).toBe("3 more files are not listed");
});
