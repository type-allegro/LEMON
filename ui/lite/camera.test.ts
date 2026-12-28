// Looking around on the map (docs/desktop.md 11.4 and 11.6).
import { describe, expect, it } from "vitest";
import { dice, invented, sample, shop, view } from "../../tests/ui/map/plans.ts";
import { far } from "./map/far.ts";
import { layout } from "./map/layout.ts";
import type { Box, Layout, Point } from "./map/shape.ts";
import {
  MOST_SCALE,
  across,
  atRest,
  groundOf,
  kept,
  onto,
  scaleOf,
  toSee,
  whole,
  zoomAt,
  zoomOf,
  zoomed,
  type Camera,
} from "./camera.ts";

const plan = shop();
const near = layout(plan, view());
const afar = far(plan, view());
const home = new Map(plan.steps.map((step) => [step.id, step.feature]));
const room = { width: 1440, height: 861 };
const start: Camera = { x: 0, y: 0, scale: 1 };

const onMap = (camera: Camera, at: Point): Point => ({
  x: (at.x - camera.x) / camera.scale,
  y: (at.y - camera.y) / camera.scale,
});
const inWindow = (camera: Camera, box: Box): Box => ({
  x: box.x * camera.scale + camera.x,
  y: box.y * camera.scale + camera.y,
  width: box.width * camera.scale,
  height: box.height * camera.scale,
});
const blockOf = (map: Layout, id: string): Box => map.blocks.find((block) => block.id === id)!;

describe("zooming", () => {
  it("leaves what is under the pointer where it is", () => {
    const at = { x: 700, y: 333 };
    const before = { x: -40, y: 25, scale: 0.9 };
    const after = zoomAt(before, at, 1.7);
    expect(after.scale).toBe(1.7);
    expect(onMap(after, at).x).toBeCloseTo(onMap(before, at).x, 9);
    expect(onMap(after, at).y).toBeCloseTo(onMap(before, at).y, 9);
  });

  it("ends at 200%, and half as small as the whole map", () => {
    expect(zoomed(start, "near", 100, near, afar).scale).toBe(MOST_SCALE);
    const least = zoomed(start, "near", 0.0001, near, afar);
    expect(least.kind).toBe("far");
    expect(least.scale).toBeCloseTo(afar.fit / 2, 9);
    const way = { ...near, kind: "free", fit: 0.6 } as const;
    expect(zoomed(start, "free", 0.0001, way, null)).toEqual({ kind: "free", scale: 0.3 });
  });

  it("goes from the steps to the features below 75% and back from 80%", () => {
    const at = (scale: number) => ({ ...start, scale });
    expect(zoomed(at(0.8), "near", 0.94, near, afar).kind).toBe("near");
    const left = zoomed(at(0.76), "near", 0.98, near, afar);
    expect(left.kind).toBe("far");
    // It goes on at the size in which all features are seen, not at three quarters of it.
    expect(left.scale).toBeCloseTo(afar.scale * ((0.76 * 0.98) / 0.75), 9);
    // A finger that trembles does not change it to and fro.
    expect(zoomed(at(left.scale), "far", 1.04, afar, afar).kind).toBe("far");
    const back = zoomed(at(left.scale), "far", 1.09, afar, afar);
    expect(back.kind).toBe("near");
    expect(back.scale).toBeGreaterThanOrEqual(0.8);
  });

  it("away from the features never leads to the steps", () => {
    let camera = atRest(afar, null, room);
    for (let i = 0; i < 40; i++) {
      const next = zoomed(camera, "far", 0.9, afar, afar);
      expect(next.kind).toBe("far");
      camera = { ...camera, scale: next.scale };
    }
  });

  it("has one number for both maps", () => {
    for (const scale of [0.3, 0.75, 1.2]) {
      expect(scaleOf(zoomOf(scale, "far", afar), "far", afar)).toBeCloseTo(scale, 9);
      expect(zoomOf(scale, "near", afar)).toBe(scale);
    }
  });

  it("keeps the feature under the pointer when the other map comes", () => {
    for (const id of ["cart", "ship", "join"]) {
      const block = blockOf(afar, id);
      const at = { x: block.x + 30, y: block.y + 20 };
      const camera = across(afar, near, start, at, 0.85, home);
      const steps = inWindow(camera, blockOf(near, id + "-1"));
      const gap = Math.hypot(
        Math.max(steps.x - at.x, 0, at.x - steps.x - steps.width),
        Math.max(steps.y - at.y, 0, at.y - steps.y - steps.height),
      );
      expect(gap, id).toBeLessThan(40);
      const back = across(near, afar, camera, at, 0.8, home);
      const again = inWindow(back, block);
      expect(at.x, id).toBeGreaterThanOrEqual(again.x - 1);
      expect(at.x, id).toBeLessThanOrEqual(again.x + again.width + 1);
    }
  });
});

describe("dragging", () => {
  it("leaves some of the map in the window, whichever way", () => {
    for (const [x, y] of [
      [1e5, 1e5],
      [-1e5, -1e5],
      [1e5, -1e5],
    ] as const) {
      const camera = kept({ x, y, scale: 1.3 }, near, room);
      const all = inWindow(camera, { x: 0, y: 0, width: near.width, height: near.height });
      expect(Math.min(all.x + all.width, room.width) - Math.max(all.x, 0)).toBeGreaterThan(70);
      expect(Math.min(all.y + all.height, room.height) - Math.max(all.y, 0)).toBeGreaterThan(70);
    }
  });
  it("does not touch a camera that is well", () => {
    const camera = { x: -20, y: 14, scale: 1 };
    expect(kept(camera, near, room)).toBe(camera);
  });
});

describe("a map nobody moved", () => {
  const small = layout(sample(867), view());
  const crowded = far(invented(dice(195), 400), view({ width: 800, height: 600 }));

  it("stands at its corner when it fits, wherever the camera was", () => {
    expect(atRest(small, { x: -300, y: -200, scale: 2 }, room)).toEqual(start);
  });
  it("is seen whole with Fit, however small, below the header", () => {
    expect(crowded.fit).toBeLessThan(0.75);
    const seen = { width: 800, height: 600 };
    const camera = whole(crowded, seen, 0.75);
    const all = inWindow(camera, { x: 0, y: 0, width: crowded.width, height: crowded.height });
    expect(all.x + all.width).toBeLessThanOrEqual(800);
    expect(all.y + all.height).toBeLessThanOrEqual(600);
    // The trunk begins at the bar of the header, and every block below it.
    expect(40 * camera.scale + camera.x).toBeCloseTo(40 * 0.75, 9);
    expect(96 * camera.scale + camera.y).toBeCloseTo(96 * 0.75, 9);
    expect(whole(small, room, 1)).toEqual(start);
  });
  it("stays where the work has led it when it does not fit, within its ends", () => {
    const seen = { width: 800, height: 600 };
    const { scale } = crowded;
    expect(atRest(crowded, null, seen)).toEqual({ x: 0, y: 0, scale });
    const moved = { x: 0, y: -50, scale };
    expect(atRest(crowded, moved, seen)).toEqual(moved);
    const over = atRest(crowded, { x: 50, y: -1e6, scale }, seen);
    expect(over.x).toBe(0);
    expect(over.y).toBeLessThan(-100);
    expect(over.y + crowded.height * scale).toBeGreaterThan(500);
  });
});

describe("following the work", () => {
  it("does nothing while the block is seen", () => {
    expect(toSee(near, start, room, 1, "join-1")).toBe(start);
  });
  it("shows a block that is out of the window, below the header", () => {
    for (const id of ["stats-1", "join-1"])
      for (const from of [
        { x: -3000, y: -2000, scale: 1.4 },
        { x: 1300, y: 800, scale: 0.9 },
      ]) {
        const box = inWindow(toSee(near, from, room, 1, id), blockOf(near, id));
        expect(box.x, id).toBeGreaterThanOrEqual(0);
        expect(box.y, id).toBeGreaterThanOrEqual(100);
        expect(box.x + box.width, id).toBeLessThanOrEqual(room.width);
        expect(box.y + box.height, id).toBeLessThanOrEqual(room.height);
      }
  });
  it("does not go anywhere for a block that is not there", () => {
    expect(toSee(near, start, room, 1, "nobody")).toBe(start);
  });
});

describe("a feature chosen from afar", () => {
  it("is shown in its steps, all of them when they fit", () => {
    const large = invented(dice(106), 40);
    const map = layout(large, view());
    const where = new Map(large.steps.map((step) => [step.id, step.feature]));
    let seen = 0;
    for (const { id } of large.features) {
      const camera = onto(map, id, room, 1, where);
      if (!camera) continue;
      expect(camera.scale).toBeGreaterThanOrEqual(0.8);
      expect(camera.scale).toBeLessThanOrEqual(1);
      const boxes = map.blocks
        .filter((block) => where.get(block.id) === id)
        .map((block) => inWindow(camera, block));
      const right = Math.max(...boxes.map((box) => box.x + box.width));
      if (right > room.width) continue;
      seen += 1;
      for (const box of boxes) expect(box.x).toBeGreaterThanOrEqual(39);
      for (const box of boxes) expect(box.y).toBeGreaterThanOrEqual(100);
    }
    expect(seen).toBeGreaterThan(0);
  });
  it("without a step has nothing to show", () => {
    expect(onto(near, "nobody", room, 1, home)).toBeNull();
  });
});

describe("the ground", () => {
  it("goes with the map, and its squares stay about as large", () => {
    expect(groundOf(start)).toEqual(start);
    for (const scale of [0.1, 0.37, 0.75, 1, 1.49, 1.5, 2]) {
      const ground = groundOf({ x: 137, y: -455, scale });
      expect(ground.scale).toBeGreaterThanOrEqual(0.75);
      expect(ground.scale).toBeLessThan(1.5);
      // A line of the ground stands at the corner of the map.
      const cell = 20 * ground.scale;
      expect(Math.abs(((137 - ground.x) / cell) % 1)).toBeCloseTo(0, 6);
      expect(ground.x).toBeLessThanOrEqual(0);
      expect(ground.y).toBeGreaterThanOrEqual(-cell);
    }
  });
});
