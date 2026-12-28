import { describe, expect, it, vi } from "vitest";
import type { Decision } from "../../../shared/journal.ts";
import { openAssumptions } from "../data/asked.ts";
import { changeable, ledgerOf, whenText, wordsIn } from "./ledger.ts";

const decision = (id: number, change: Partial<Decision> = {}): Decision => ({
  ...{ id, number: id, workspace: "p", key: `key ${id}`, value: `Text ${id}.` },
  ...{ status: "assumption", actor: "codex", session: 1, episode: null, event: null },
  ...{ rationale: null, paths: [], supersedes: null, replacedBy: null },
  ...{ created: id * 100, confirmed: null, seq: id },
  ...change,
});
const mine = (id: number, change: Partial<Decision> = {}) =>
  decision(id, { status: "decided", actor: "person", ...change });

const all = [
  decision(1),
  mine(2),
  decision(3, { status: "confirmed", confirmed: 900 }),
  decision(4),
  // An assumption of 5 that the person put into other words at 8, and those once more at 10.
  decision(5, { status: "replaced", replacedBy: 8 }),
  decision(6, { status: "retired" }),
  mine(8, { status: "replaced", supersedes: 5, replacedBy: 10 }),
  mine(10, { supersedes: 8 }),
];
const at = (moment: number | null) => {
  const { current, former } = ledgerOf(all, moment);
  const say = (entries: typeof current) =>
    entries.map(({ decision, state, from }) => `${decision.id} ${state} ${from}`);
  return { current: say(current), former: say(former) };
};

describe("the table of decisions (section 12.9)", () => {
  it("open assumptions come first, then the person's decisions, then the confirmed, the newest first", () => {
    expect(at(null).current).toEqual([
      "4 open assumption",
      "1 open assumption",
      "10 settled person",
      "2 settled person",
      "3 settled confirmed",
    ]);
  });

  it("a confirmed one counts from its confirmation, not from when it was assumed", () => {
    const late = decision(1, { status: "confirmed", confirmed: 990 });
    const early = decision(7, { status: "confirmed", confirmed: 800 });
    expect(
      ledgerOf([early, late], null).current.map(({ decision: { id }, when }) => [id, when]),
    ).toEqual([
      [1, 990],
      [7, 800],
    ]);
  });

  it("what was replaced or retired stands apart, with where it came from", () => {
    expect(at(null).former).toEqual([
      "8 replaced person",
      "5 replaced assumption",
      "6 retired assumption",
    ]);
  });

  it("an earlier time has what was said then, as it was then", () => {
    expect(at(850)).toEqual({
      current: [
        "4 open assumption",
        "3 open assumption",
        "1 open assumption",
        "8 settled person",
        "2 settled person",
      ],
      former: ["5 replaced assumption", "6 retired assumption"],
    });
    expect(at(550).current).toEqual([
      "5 open assumption",
      "4 open assumption",
      "3 open assumption",
      "1 open assumption",
      "2 settled person",
    ]);
    expect(at(50)).toEqual({ current: [], former: [] });
  });

  it("has the open assumptions that the number in the tab counts", () => {
    const plain = all.filter(({ status }) => status !== "replaced");
    for (const moment of [null, 50, 250, 899, 900, 5000]) {
      const open = ledgerOf(plain, moment).current.filter(({ state }) => state === "open");
      expect(open.map(({ decision }) => decision.id).sort()).toEqual(
        openAssumptions(plain, moment)
          .map(({ id }) => id)
          .sort(),
      );
    }
  });

  it("only what holds can be changed, and only an assumption be confirmed", () => {
    expect(all.map(({ id, status }) => [id, changeable(status)])).toEqual([
      [1, { confirm: true, change: true }],
      [2, { confirm: false, change: true }],
      [3, { confirm: false, change: true }],
      [4, { confirm: true, change: true }],
      [5, { confirm: false, change: false }],
      [6, { confirm: false, change: false }],
      [8, { confirm: false, change: false }],
      [10, { confirm: false, change: true }],
    ]);
  });
});

describe("the words of a decision", () => {
  it("has code as code and no last full stop", () => {
    const code = { kind: "code", text: "expense list" };
    expect(wordsIn("`expense list` keeps its order.")).toEqual([
      code,
      { kind: "text", text: " keeps its order" },
    ]);
    expect(wordsIn("Sort `expense list`.")).toEqual([{ kind: "text", text: "Sort " }, code]);
    expect(wordsIn("Wait and see...")).toEqual([{ kind: "text", text: "Wait and see..." }]);
    expect(wordsIn("one ` alone.")).toEqual([{ kind: "text", text: "one ` alone" }]);
  });
});

describe("when something was decided", () => {
  const now = new Date(2026, 11, 25, 14, 31).getTime();
  const on = (...date: [number, number, number, number, number]) => new Date(...date).getTime();

  it("today has the time, another day the date, another year that too", () => {
    expect(whenText(on(2026, 11, 25, 9, 5), now, "en")).toBe("09:05");
    expect(whenText(on(2026, 11, 3, 10, 0), now, "en")).toBe("3 Dec");
    expect(whenText(on(2026, 11, 3, 10, 0), now, "ko")).toBe("12.03");
    expect(whenText(on(2025, 8, 30, 10, 0), now, "en")).toBe("30 Sep 2025");
    expect(whenText(on(2025, 8, 30, 10, 0), now, "ko")).toBe("2025.09.30");
  });

  it("a list of days is written without making a format for each of them", () => {
    const made = vi.spyOn(Intl, "DateTimeFormat");
    for (let day = 1; day < 25; day++) whenText(on(2026, 11, day, 10, 0), now, "en");
    expect(made).not.toHaveBeenCalled();
    made.mockRestore();
  });
});
