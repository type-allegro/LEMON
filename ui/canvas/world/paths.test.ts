// The lines of the plan (docs/canvas-timeline.md section 12): where they run in the reference, how
// they look, and that none runs over a block it does not lead to.
import { describe, expect, it } from "vitest";
import type { StepLook } from "../../scene/types.ts";
import { nas } from "../../scene/testing.ts";
import { bottom, layoutOf, right, type Box, type Standing } from "./layout.ts";
import { change, features, letters, now, step } from "./testing.ts";
import { nearest, pathOf, wiresOf, type Wire } from "./paths.ts";

const NOTHING = { isDone: false, held: new Set<string>() };
const draw = (
  steps: readonly Standing[],
  more: Partial<typeof NOTHING> = {},
  own = [...new Set(steps.map(({ feature }) => feature))].map((id) => ({ id })),
) => {
  const layout = layoutOf(own, steps, letters);
  const tied = steps.map((one) => ({ ...one, agents: ["codex" as const] }));
  return { layout, wires: wiresOf(layout, tied, { ...NOTHING, ...more }) };
};
const by = (wires: readonly Wire[], id: string) => wires.find((wire) => wire.id === id)!;

/** The corners of a way: where it starts, turns and ends. */
const corners = ({ d }: Wire): [number, number][] =>
  [...d.matchAll(/(?:^M|Q|L(?=[^LQ]*$))([\d.-]+) ([\d.-]+)/g)].map(([, x, y]) => [
    Number(x),
    Number(y),
  ]);

/** The blocks a way runs over, by its straight parts. */
function over(wire: Wire, blocks: ReadonlyMap<string, Box>): string[] {
  const points = corners(wire);
  return [...blocks].flatMap(([id, box]) =>
    points.some((from, i) => {
      const to = points[i + 1];
      if (!to) return false;
      const [left, end] = [Math.min(from[0], to[0]), Math.max(from[0], to[0])];
      const [top, low] = [Math.min(from[1], to[1]), Math.max(from[1], to[1])];
      return left < right(box) - 1 && end > box.x + 1 && top < bottom(box) - 1 && low > box.y + 1;
    })
      ? [id]
      : [],
  );
}

describe("the lines of the reference", () => {
  const { wires } = draw(change, {}, features);

  it("lead from the plan to each feature and divide at 150", () => {
    // Everything stands 44 higher here: the bar of the window is not in it.
    expect(corners(by(wires, "plan-bud"))).toEqual([
      ...[
        [566, 80],
        [566, 106],
      ],
      ...[
        [186, 106],
        [186, 130],
      ],
    ]);
    expect(wires.filter(({ id }) => id.startsWith("plan-"))).toHaveLength(4);
  });

  it("divide 14 below a step, 18 with a dropped one, and come together in the middle", () => {
    expect(corners(by(wires, "b1-b2"))[1]).toEqual([186, 232 + 58 + 14 - 44]);
    expect(corners(by(wires, "s3-s5"))[1]).toEqual([984, 396 + 82 + 18 - 44]);
    expect(corners(by(wires, "b2-b4"))[1]).toEqual([105, (396 + 428) / 2 - 44]);
  });

  it("run straight from the command to its description, and through the space where it stands lower", () => {
    expect(corners(by(wires, "b4-d2"))).toEqual([
      [286, 428 + 38 - 44],
      [364, 428 + 38 - 44],
    ]);
    const lower = change.map((one) => (one.id === "d1" ? { ...one, look: "doing" as const } : one));
    const { wires: moved } = draw(
      lower.map((one) => (one.id === "d1" ? { ...one, shows: 180 } : one)),
      {},
      features,
    );
    const way = corners(by(moved, "b4-d2"));
    expect(way.map(([x]) => x)).toEqual([286, 350, 350, 364]);
  });

  it("lead from the last step of each feature to the end", () => {
    const ends = wires.filter(({ id }) => id.startsWith("end-")).map(({ id }) => id);
    expect(ends.sort()).toEqual(["end-b5", "end-c4", "end-d2", "end-s6"]);
    expect(corners(by(wires, "end-b5"))[1]).toEqual([186, 728 - 24 - 44]);
  });

  it("look as the step they lead to", () => {
    const looks = Object.fromEntries(wires.map(({ id, look }) => [id, look]));
    expect(looks).toMatchObject({
      ...{ "plan-spd": "done", "head-b1": "done", "b2-b4": "doing", "b4-b5": "todo" },
      ...{ "s3-s4": "off", "s3-s5": "doing", "s5-s6": "todo", "end-c4": "todo" },
    });
    expect(by(wires, "s3-s5").agent).toBe("codex");
    expect(by(wires, "b4-b5").agent).toBeNull();
    const { wires: done } = draw(change, { isDone: true }, features);
    expect(by(done, "end-c4").look).toBe("done");
  });

  it("are yellow between the steps that a request holds, and lie over the others", () => {
    const { wires: lit } = draw(now, { held: new Set(["b3", "b4", "b5", "d2"]) }, features);
    const held = lit.filter(({ look }) => look === "held").map(({ id }) => id);
    expect(held.sort()).toEqual(["b3-b4", "b4-b5", "b4-d2"]);
    expect(lit.slice(-3).every(({ look }) => look === "held")).toBe(true);
  });
});

describe("a way", () => {
  it("has round corners, smaller where there is no room for them", () => {
    const at = (x: number, y: number) => ({ x, y });
    expect(pathOf([at(0, 0), at(0, 40), at(40, 40)])).toBe("M0 0L0 28Q0 40 12 40L40 40");
    expect(pathOf([at(0, 0), at(0, 10), at(40, 10)])).toBe("M0 0L0 5Q0 10 5 10L40 10");
    expect(pathOf([at(0, 0), at(0, 0), at(0, 10)])).toBe("M0 0L0 10");
  });

  it("is not drawn twice: a step after another that comes after the first says it already", () => {
    const before = new Map([
      ["a", []],
      ["b", ["a"]],
      ["c", ["a", "b"]],
    ]);
    expect(nearest(before).get("c")).toEqual(["b"]);
  });

  it("goes beside the steps that stand between two others", () => {
    const { layout, wires } = draw([
      ...[step("a", "f"), step("c", "f"), step("b", "f", "todo", ["a"])],
      ...[step("d", "f", "todo", ["b"]), step("e", "f", "todo", ["c", "d"])],
    ]);
    expect(over(by(wires, "c-e"), layout.blocks)).toEqual([]);
    expect(corners(by(wires, "c-e")).length).toBeGreaterThan(4);
  });

  it("passes a whole feature between two others where nothing stands", () => {
    const { layout, wires } = draw([
      step("a", "f"),
      ...[step("b", "g"), step("c", "g", "todo", ["b"]), step("d", "g", "todo", ["c"])],
      ...[step("e", "h"), step("x", "h", "todo", ["a", "e"])],
    ]);
    expect(over(by(wires, "a-x"), layout.blocks)).toEqual([]);
  });

  it("never runs over a block in a plan of any order", () => {
    const LOOKS: StepLook[] = ["todo", "doing", "done"];
    for (let seed = 1; seed <= 300; seed++) {
      let at = seed;
      const upTo = (count: number) => {
        at = (at * 16807) % 2147483647;
        return Math.floor((at / 2147483647) * count);
      };
      const steps = Array.from({ length: 2 + upTo(11) }, (_, i) =>
        step(
          `s${i}`,
          `f${upTo(1 + (seed % 4))}`,
          LOOKS[upTo(3)],
          i === 0 ? [] : [...new Set(Array.from({ length: upTo(3) }, () => `s${upTo(i)}`))],
        ),
      );
      const { layout, wires } = draw(steps);
      for (const wire of wires)
        expect(over(wire, layout.blocks), `plan ${seed} ${wire.id}: ${wire.d}`).toEqual([]);
    }
  });
});

it("a line to a step of a paired computer that is away has no colour, and nothing flows in it", () => {
  const { layout } = draw([step("a", "bud", "doing")]);
  const to = (away: number | null) => {
    const tied = [{ ...step("a", "bud", "doing"), agents: ["codex" as const], place: nas(away) }];
    return wiresOf(layout, tied, NOTHING).map(({ look, agent }) => [look, agent]);
  };
  expect(to(null)).toContainEqual(["doing", "codex"]);
  expect(to(5)).toContainEqual(["done", null]);
  expect(to(5).filter(([look, agent]) => look === "doing" || agent !== null)).toEqual([]);
});
