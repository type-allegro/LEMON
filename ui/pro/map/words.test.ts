import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLanguage } from "../../l10n/index.ts";
import type { FileMark, Work } from "./calc/types.ts";
import { doesText, sayFile } from "./words.ts";

const AT = new Date(2026, 5, 1, 14, 5).getTime();
const mark = (more: Partial<FileMark>): FileMark => ({
  ...{ work: null, change: null, next: false, reach: null, check: null, later: null },
  ...more,
});
const work = (more: Partial<Work>): Work => ({
  ...{ kind: "edit", who: ["codex"], since: AT, until: null },
  ...more,
});

beforeEach(() => setLanguage("en"));
afterEach(() => setLanguage("en"));

describe("doesText", () => {
  it("says what goes on now, and in the past what is over", () => {
    expect(doesText(work({}))).toBe("Editing");
    expect(doesText(work({ until: AT }))).toBe("Edited");
    expect(doesText(work({ kind: "read", until: AT }))).toBe("Read");
  });
  it("says that somebody waits as long as it is shown, and that each has a copy", () => {
    expect(doesText(work({ kind: "wait", until: AT }))).toBe("Waiting");
    expect(doesText(work({ copies: true, who: ["codex", "claude-code"] }))).toBe("A copy each");
  });
});

describe("sayFile", () => {
  it("is the name alone where the map shows nothing else", () => {
    expect(sayFile("src/a.ts", null, undefined)).toBe("a.ts");
    expect(sayFile("src/a.ts", mark({}), { uses: [], usedBy: [] })).toBe("a.ts");
  });
  it("says everything the map shows of a file, in both languages", () => {
    const all = mark({
      change: { status: "modified", added: 5, removed: 1 },
      work: work({}),
      check: { state: "stale", at: AT },
    });
    const links = { uses: ["lib/x.ts"], usedBy: ["a", "b", "c", "d", "e"].map((n) => `u/${n}.ts`) };
    expect(sayFile("src/a.ts", all, links)).toBe(
      "a.ts, changed, 5 added, 1 removed, Codex: Editing since 14:05, changed after the checks at 14:05, uses x.ts, used by a.ts, b.ts, c.ts and 2 more files",
    );
    setLanguage("ko");
    expect(sayFile("src/a.ts", all, links)).toContain("Codex: 14:05부터 수정");
  });
  it("says a use of the reach by its names, an indirect one, and a file that comes later", () => {
    const direct = mark({ reach: { how: "direct", names: ["read", "write"] } });
    expect(sayFile("a.ts", direct, undefined)).toBe("a.ts, read, write");
    expect(sayFile("a.ts", mark({ reach: { how: "indirect", names: [] } }), undefined)).toBe(
      "a.ts, indirect",
    );
    expect(sayFile("a.ts", mark({ later: AT }), undefined)).toBe("a.ts, from 14:05");
    expect(sayFile("a.ts", mark({ next: true }), undefined)).toBe("a.ts, if allowed");
  });
});
