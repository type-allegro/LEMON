import { describe, expect, it } from "vitest";
import type { AppEvent, AppRequest } from "../../../shared/app.ts";
import type { Decision } from "../../../shared/journal.ts";
import type { Approval, ApprovalRule } from "../../../shared/session.ts";
import {
  appliesOf,
  dangersOf,
  isThere,
  keptOf,
  lasting,
  marksOf,
  nameFor,
  passesOf,
  seenOf,
} from "./rows.ts";

const MINUTE = 60_000;
const seen = { from: 100, now: 200 };

const event = (at: number, more: Partial<AppEvent> = {}) =>
  ({ at, until: at, kind: "edit", text: { code: "", args: {}, text: "" }, ...more }) as AppEvent;
const approval = (more: Partial<Approval>) =>
  ({ risk: [], rule: null, decided: null, decidedBy: null, requested: 0, ...more }) as Approval;
const decision = (id: number, more: Partial<Decision> = {}): Decision =>
  ({
    ...{ id, value: `Decision ${id}`, status: "decided", actor: "person", created: 110 },
    ...{ confirmed: null, replacedBy: null },
    ...more,
  }) as Decision;

describe("the time on screen", () => {
  it("begins with the first event of the day", () => {
    const events = [event(50), event(120), event(150)];
    expect(seenOf(events, 100, 200)).toEqual({ from: 120, now: 200 });
  });

  it("shows an hour of a day on which nothing happened, and none of the day before", () => {
    expect(seenOf([], 0, 90 * MINUTE).from).toBe(30 * MINUTE);
    expect(seenOf([], 0, 20 * MINUTE).from).toBe(0);
  });
});

describe("what passes without asking", () => {
  it("is what the lasting rules let pass", () => {
    const rules = [
      { id: "a", session: null, created: 1 },
      { id: "b", session: 4, created: 1 },
      { id: "c", session: null, created: 300 },
    ] as ApprovalRule[];
    expect(lasting(rules, 200).map(({ id }) => id)).toEqual(["a"]);
  });

  it("counts only requests that the rule itself answered on this day", () => {
    const passes = passesOf(
      [
        approval({ rule: "a", decidedBy: "rule", decided: 180 }),
        approval({ rule: "a", decidedBy: "rule", decided: 120 }),
        approval({ rule: "a", decidedBy: "rule", decided: 90 }),
        approval({ rule: "a", decidedBy: "rule", decided: 210 }),
        // The person answered with `Always`, which made the rule.
        approval({ rule: "a", decidedBy: "person", decided: 130 }),
        approval({ rule: "b", decidedBy: "rule", decided: 140 }),
      ],
      seen,
    );
    expect([...passes]).toEqual([
      ["a", [120, 180]],
      ["b", [140]],
    ]);
  });
});

describe("what always asks", () => {
  const danger = [{ kind: "delete", severity: "danger" }] as unknown as Approval["risk"];
  const warn = [{ kind: "network", severity: "warn" }] as unknown as Approval["risk"];

  it("is a request with a danger, as it stood at the line", () => {
    const waits = dangersOf(
      [
        approval({ risk: danger, requested: 150, decided: 160 }),
        approval({ risk: warn, requested: 151, decided: 161 }),
        approval({ risk: danger, requested: 190 }),
        approval({ risk: danger, requested: 180, decided: 250 }),
        approval({ risk: danger, requested: 80, decided: 110 }),
        approval({ risk: danger, requested: 80, decided: 90 }),
        approval({ risk: danger, requested: 210 }),
      ],
      seen,
    );
    expect(waits).toEqual([
      { from: 100, to: 110 },
      { from: 150, to: 160 },
      { from: 180, to: null },
      { from: 190, to: null },
    ]);
  });

  it("is putting a result on main, which waits once", () => {
    const text = { code: "ask.title.apply", args: {}, text: "" };
    const events = [
      event(120, { kind: "wait", until: 130, text }),
      event(140, { kind: "wait", until: 150 }),
    ];
    const open = [{ kind: "apply", state: "open", at: 170 }] as AppRequest[];
    const then = { from: 120, to: 130 };
    expect(appliesOf(events, [], seen)).toEqual([then]);
    expect(appliesOf(events, open, seen)).toEqual([then, { from: 170, to: null }]);
    const told = [...events, event(170, { kind: "wait", until: null, text })];
    expect(appliesOf(told, open, seen)).toEqual([then, { from: 170, to: null }]);
  });
});

describe("the decisions", () => {
  const all = [
    decision(1),
    decision(2, { status: "confirmed", actor: "codex", confirmed: 150 }),
    decision(3, { status: "assumption", actor: "codex" }),
    decision(4, { status: "retired" }),
    decision(5, { status: "replaced", replacedBy: 1 }),
  ];

  it("are those that hold and are the person's or confirmed", () => {
    expect(keptOf(all, null).map(({ decision: { id }, from }) => [id, from])).toEqual([
      [1, "person"],
      [2, "confirmed"],
    ]);
    // Before it was confirmed it was an assumption.
    expect(keptOf(all, 140).map(({ decision: { id } }) => id)).toEqual([1]);
  });

  it("have a mark when they were written and when they were confirmed", () => {
    expect(marksOf(all[0]!, seen)).toEqual([110]);
    expect(marksOf(all[1]!, seen)).toEqual([110, 150]);
    expect(marksOf(all[1]!, { from: 120, now: 140 })).toEqual([]);
  });

  it("are not written twice", () => {
    const kept = keptOf(all, null);
    expect(isThere(kept, "  decision  1. ")).toBe(true);
    expect(isThere(kept, "Decision 3")).toBe(false);
  });

  it("have a name the host takes", () => {
    expect([...nameFor("값".repeat(300))]).toHaveLength(200);
    expect(nameFor("short")).toBe("short");
  });
});
