import { describe, expect, it } from "vitest";
import type { AppRequest, Comparison, ConflictDetail } from "../../../shared/app.ts";
import { request } from "../../state/testing.ts";
import {
  callsOf,
  checksOf,
  endOf,
  nameIn,
  othersOf,
  rowsOf,
  sidesOf,
  takenAt,
  takenOf,
  type Side,
} from "./say.ts";

const gives = (text: string, ok = true) => ({ text, ok });
const version = (agent: string, more: Partial<Comparison["sides"][number]> = {}) => ({
  ...{ agent, tools: ["codex" as const], places: [], checks: null, says: null, assumed: [] },
  ...{ attempts: 1, took: 60_000, ...more },
});
const compared = (more: Partial<Comparison> = {}): Comparison => ({
  ...{ run: "r1", path: "a.ts", symbol: null, files: [{ path: "a.ts", taken: null }] },
  ...{ base: { places: [], checks: null }, sides: [version("a"), version("b")], examples: [] },
  ...more,
});
const side = (agent: string, more: Partial<Side> = {}): Side => ({
  ...{ agent, tools: ["codex"], answer: null, says: null, checks: null, took: null, ...more },
});
const conflict = (id: string, path: string, more: Partial<AppRequest> = {}): AppRequest =>
  request(id, {
    ...{ kind: "conflict", via: "run", state: "open", ended: null },
    detail: { kind: "conflict", run: "r1", path, sides: [], checks: null },
    ...more,
  });

describe("the examples", () => {
  const row = (...sides: Comparison["examples"][number]["sides"]) =>
    rowsOf({ examples: [{ input: "x", base: gives("base"), sides }] })[0]!.state;

  it("differ when the versions give something else", () => {
    expect(row(gives("1"), gives("2"))).toBe("differ");
    expect(row(gives("1"), gives("1", false))).toBe("differ");
    expect(row(gives("1"), gives("1"))).toBe("same");
  });

  it("say nothing of a difference before both versions answered", () => {
    expect(row(gives("1"), null)).toBe("open");
    expect(row(null, null)).toBe("open");
  });

  it("are none before the host compared", () => {
    expect(rowsOf(null)).toEqual([]);
  });

  it("says dates of one year as days, as the card of the request does", () => {
    const [row] = rowsOf({
      examples: [
        { input: "03/04/2026", base: null, sides: [gives("2026-04-03"), gives("2026-03-04")] },
      ],
    });
    expect(row!.gives.map((one) => one?.text)).toEqual(["April 3", "March 4"]);
    expect(row!.state).toBe("differ");
  });
});

describe("the versions", () => {
  const detail: Pick<ConflictDetail, "sides"> = {
    sides: [
      { agent: "a", tools: ["codex"], answer: "4", says: "day first" },
      { agent: "b", tools: ["claude-code"], answer: null, says: null },
    ],
  };

  it("have what the request says until the host compared", () => {
    expect(sidesOf(detail, null)).toEqual([
      side("a", { answer: "4", says: "day first" }),
      side("b", { tools: ["claude-code"] }),
    ]);
  });

  it("are found by their letter, whatever their order in the comparison", () => {
    const of = compared({
      sides: [version("b", { took: 2, says: "month first" }), version("a", { took: 1 })],
    });
    expect(sidesOf(detail, of).map(({ took, says }) => [took, says])).toEqual([
      [1, "day first"],
      [2, "month first"],
    ]);
  });

  it("say one thing of their checks when all pass the same number", () => {
    const checks = (passed: number, total: number) => ({ checks: { passed, total } });
    expect(checksOf([side("a", checks(9, 9)), side("b", checks(9, 9))])).toEqual({ all: 9 });
    const other = [side("a", checks(8, 9)), side("b", checks(9, 9))];
    expect(checksOf(other)).toEqual({ each: other });
    const one = [side("a", checks(9, 9)), side("b")];
    expect(checksOf(one)).toEqual({ each: [one[0]] });
    expect(checksOf([side("a"), side("b")])).toBeNull();
  });
});

describe("the conversations of a version", () => {
  const agents = [
    { letter: "a", tool: "codex" as const, session: 3 },
    { letter: "b", tool: "claude-code" as const, session: 4 },
    { letter: "c", tool: "claude-code" as const, session: 5 },
  ];
  const calls = [3, 4, 5, null].map((session) => ({ id: `call/${session}`, session }));

  it("are that of its agent", () => {
    expect(callsOf(side("b", { tools: ["claude-code"] }), agents, calls)).toEqual(["call/4"]);
  });

  it("are those whose tool is the only one of its kind, for the work of several", () => {
    expect(callsOf(side("a", { tools: ["codex", "claude-code"] }), agents, calls)).toEqual([
      "call/3",
    ]);
  });

  it("ended with the last work before the question", () => {
    const work = [
      { calls: ["call/3"], ended: 10 },
      { calls: ["call/3"], ended: 20 },
      { calls: ["call/3"], ended: 40 },
      { calls: ["call/4"], ended: 25 },
      { calls: ["call/3"], ended: null },
    ];
    expect(endOf(work, ["call/3"], 30)).toBe(20);
    expect(endOf(work, ["call/9"], 30)).toBeNull();
  });
});

describe("the version that was taken", () => {
  const files = [{ path: "a.ts", taken: "b" }];
  const ended = {
    ...{ at: 50, how: "answered" as const, by: "window" as const },
    text: { code: "x", args: {}, text: "Answered" },
  };

  it("is none while the file waits", () => {
    const waits = [{ path: "a.ts", taken: null }];
    expect(takenOf(waits, { path: "a.ts", ended: null, mine: null })).toBeNull();
  });

  it("is what this window sent, before the host tells of it", () => {
    const mine = { by: "a", at: 40, words: "" };
    const waits = [{ path: "a.ts", taken: null }];
    expect(takenOf(waits, { path: "a.ts", ended: null, mine })).toEqual({ ...mine, isMe: true });
  });

  it("is what the host says, with its time", () => {
    const mine = { by: "a", at: 40, words: "both" };
    expect(takenOf(files, { path: "a.ts", ended, mine })).toEqual({
      ...{ by: "b", at: 50, words: "", isMe: true },
    });
    expect(takenOf(files, { path: "a.ts", ended: { ...ended, by: "agent" }, mine: null })).toEqual({
      ...{ by: "b", at: 50, words: "", isMe: false },
    });
  });

  it("has no time where nobody says when", () => {
    expect(takenOf(files, { path: "a.ts", ended: null, mine: null })).toEqual({
      ...{ by: "b", at: null, words: "", isMe: false },
    });
  });

  it("is that of the last time a file did not fit", () => {
    const twice = [...files, { path: "a.ts", taken: null }];
    expect(takenOf(twice, { path: "a.ts", ended: null, mine: null })).toBeNull();
  });

  it("was not taken yet at an earlier moment", () => {
    const taken = takenOf(files, { path: "a.ts", ended, mine: null });
    expect(takenAt(taken, null)).toBe(taken);
    expect(takenAt(taken, 49)).toBeNull();
    expect(takenAt(taken, 50)).toBe(taken);
  });
});

describe("the other files that wait", () => {
  const files = ["a.ts", "b.ts", "c.ts", "d.ts"].map((path) => ({
    path,
    taken: path === "c.ts" ? "a" : null,
  }));
  const at = { id: "r-b", path: "b.ts", runs: ["r1"] };

  it("are counted without this one and without those that were answered", () => {
    expect(othersOf(files, at, [conflict("r-b", "b.ts")])).toEqual({ count: 2, next: null });
    expect(othersOf([{ path: "b.ts", taken: null }], at, [])).toEqual({ count: 0, next: null });
  });

  it("lead to the next one that is asked about, and to those before it after the last", () => {
    const open = [conflict("r-a", "a.ts"), conflict("r-b", "b.ts"), conflict("r-d", "d.ts")];
    expect(othersOf(files, at, open)).toEqual({ count: 2, next: "r-d" });
    expect(othersOf(files, at, open.slice(0, 2))).toEqual({ count: 2, next: "r-a" });
  });

  it("are of the same work, and the same file can be asked about again", () => {
    const other = conflict("r-x", "d.ts");
    const detail = { ...other.detail, run: "r2" } as ConflictDetail;
    expect(othersOf(files, at, [{ ...other, detail }]).next).toBeNull();
    const again = [{ path: "b.ts", taken: "a" }];
    expect(othersOf(again, at, [conflict("r-b2", "b.ts")])).toEqual({ count: 1, next: "r-b2" });
    expect(othersOf(again, at, [conflict("r-b2", "b.ts", { state: "ended" })])).toEqual({
      ...{ count: 0, next: null },
    });
  });
});

it("the name of a computer in a sentence has 32 letters at most", () => {
  expect(nameIn({ name: "nas" })).toBe("nas");
  expect(nameIn({ name: "a".repeat(32) })).toBe("a".repeat(32));
  expect(nameIn({ name: "a".repeat(33) })).toBe(`${"a".repeat(31)}…`);
  // Letters are counted, and none is cut in two.
  expect(nameIn({ name: "🍋".repeat(33) })).toBe(`${"🍋".repeat(31)}…`);
});
