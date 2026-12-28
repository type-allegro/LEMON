import { describe, expect, it } from "vitest";
import { MINUTE, NOON, made, madePlan, madeStep } from "./madeEvents.ts";
import { build, trackOf } from "./model.ts";
import { eventIn } from "./shown.ts";

const min = (minutes: number) => NOON + minutes * MINUTE;
const A = { step: "a" };
const model = build(
  [
    made(1, "read", min(0), A),
    made(2, "message", min(1), A),
    made(3, "read", min(1.5), A),
    made(4, "edit", min(2), A),
    made(5, "edit", min(3), { ...A, call: "codex/b", actor: "codex" }),
    made(6, "check", min(8), { ...A, until: min(9), ok: true }),
  ],
  madePlan([madeStep("a")]),
  [],
);
const track = trackOf(model, "step:a")!;
const shown = (kind: "read" | "edit" | "check", from: number, at: number, who = "claude-code") =>
  eventIn(track, { who: who as "codex", kind, from: min(from) }, min(at))?.id;

describe("the event a clip shows at the pointer", () => {
  it("is the last one of its kind up to there", () => {
    expect([shown("read", 0, 0.5), shown("read", 0, 1.2), shown("read", 0, 1.8)]).toEqual([
      ...[1, 1, 3],
    ]);
    expect(shown("check", 8, 8.5)).toBe(6);
  });

  it("is the first one of the clip when the pointer is before it", () => {
    expect(shown("read", 0, -1)).toBe(1);
    expect(shown("edit", 2, 1.9)).toBe(4);
  });

  it("is of the lane of the clip", () => {
    expect(shown("edit", 3, 3.5, "codex")).toBe(5);
    expect(shown("edit", 3, 3.5, "cursor")).toBeUndefined();
  });
});
