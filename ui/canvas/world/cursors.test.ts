// Where the cursors of the agents stand (docs/canvas-timeline.md section 12, and SPEC.md 7.1 of the
// reference).
import { describe, expect, it } from "vitest";
import type { AppEvent } from "../../../shared/app.ts";
import type { SceneCall, SceneStep, StepLook } from "../../scene/types.ts";
import { cursorsOf } from "./cursors.ts";
import { nas } from "../../scene/testing.ts";
import type { Box } from "./layout.ts";
import { deed } from "./testing.ts";

const call = (
  id: string,
  step: string | null,
  state: SceneCall["state"] = "working",
  limit: number | null = null,
): SceneCall => ({
  ...{ id, agent: "codex", title: id, state, ended: null, step, does: null, limit },
});
const step = (id: string, look: StepLook, started = 0) => ({ id, look, started }) as SceneStep;
const box = (w = 200, h = 76): Box => ({ x: 100, y: 100, w, h });

const cursors = (
  calls: SceneCall[],
  steps: SceneStep[],
  more: {
    deeds?: AppEvent[];
    boxes?: Record<string, Box>;
    own?: Record<string, number>;
    asked?: string[];
  } = {},
) =>
  cursorsOf(
    calls,
    steps,
    more.deeds ?? [],
    {
      blocks: new Map(steps.map(({ id }) => [id, more.boxes?.[id] ?? box()])),
      own: new Map(Object.entries(more.own ?? {})),
    },
    new Set(more.asked),
  );

describe("a cursor", () => {
  it("stands on the step its conversation is on, where the reference has it", () => {
    expect(cursors([call("a", "s")], [step("s", "doing")])).toEqual([
      { call: "a", agent: "codex", works: true, x: 228, y: 150 },
    ]);
    // A narrow block of the reference that waits, as high as the one beside it.
    const boxes = { s: box(150, 152) };
    expect(
      cursors([call("a", "s", "waiting")], [step("s", "waiting")], { boxes, own: { s: 108 } }),
    ).toEqual([{ call: "a", agent: "codex", works: false, x: 184, y: 208 }]);
  });

  it("stands still at a usage limit, where it works no more", () => {
    const [at] = cursors([call("a", "s", "idle", 1)], [step("s", "doing")]);
    expect(at).toEqual({ call: "a", agent: "codex", works: false, x: 228, y: 150 });
  });

  it("hangs below a block that says at its lower edge how long it waits", () => {
    const [at] = cursors([call("a", "s", "waiting")], [step("s", "waiting")], { own: { s: 76 } });
    expect(at!.y).toBe(166);
  });

  it("goes with what was done last, until another step is begun", () => {
    const steps = [step("s", "doing", 10), step("t", "doing", 30)];
    const deeds = (at: number) => [deed(1, "edit", { call: "a", step: "s", at })];
    const [early, late] = [20, 40].map(
      (at) =>
        cursors([call("a", "t")], steps, {
          deeds: deeds(at),
          boxes: { t: { ...box(), x: 500 } },
        })[0]!.x,
    );
    expect(early).toBe(628);
    expect(late).toBe(228);
  });

  it("is not there for a conversation that ended or stands on nothing, and where two answers are asked", () => {
    const steps = [step("s", "doing"), step("t", "done"), step("u", "waiting")];
    expect(cursors([call("a", "s", "ended")], steps)).toEqual([]);
    expect(cursors([call("a", null), call("b", "t")], steps)).toEqual([]);
    expect(cursors([call("a", "u")], steps, { asked: ["u"] })).toEqual([]);
  });

  it("is there for a conversation of a paired computer, and not while that is away", () => {
    const far = (away: number | null) => [{ ...call("a", "s"), place: nas(away) }];
    expect(cursors(far(null), [step("s", "doing")])).toHaveLength(1);
    expect(cursors(far(5), [step("s", "doing")])).toEqual([]);
  });

  it("stands beside the others on the same block", () => {
    const all = cursors(
      ["a", "b", "c", "d"].map((id) => call(id, "s")),
      [step("s", "doing")],
    );
    const places = all.map(({ x, y }) => `${x} ${y}`);
    expect(new Set(places).size).toBe(4);
    for (const { x } of all) expect(x).toBeGreaterThanOrEqual(100);
  });
});
