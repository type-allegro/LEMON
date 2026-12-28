import { describe, expect, it } from "vitest";
import { layoutCode } from "./code.ts";
import { layout } from "./files.ts";
import { graphOf, projectOfSize } from "./graph.fixture.ts";
import { layoutNames } from "./names.ts";
import {
  around,
  atRest,
  centre,
  drawnPart,
  fileAt,
  fit,
  fromTop,
  held,
  isSeen,
  levelAt,
  nextZoom,
  partOf,
  placeAt,
  rectOf,
  scaleOf,
  shiftOf,
  show,
  turnTo,
  visibleFiles,
  visibleNames,
  zoomAt,
  ZOOM,
  type View,
} from "./view.ts";

const ROOM = { w: 874, h: 551 };
const made = projectOfSize(300, 45);
const input = { graph: graphOf(made), project: "demo", room: ROOM };
const files = layout(input);
const names = layoutNames(input);
const view: View = { level: "files", zoom: 1, x: -300, y: -200 };

describe("the level by the zoom", () => {
  it("is Names below 60%, Files up to 160%, and Code above", () => {
    expect([0.4, 0.59, 0.61, 1, 1.59, 1.61, 2.2].map((zoom) => levelAt(zoom, null))).toEqual([
      "names",
      "names",
      "files",
      "files",
      "files",
      "code",
      "code",
    ]);
  });
  it("does not flicker around the two zooms", () => {
    for (const edge of [0.6, 1.6]) {
      let level = levelAt(edge * 1.2, null);
      const seen: string[] = [];
      for (const by of [1.01, 0.99, 1.01, 0.98, 1.02]) {
        const next = levelAt(edge * by, level);
        if (next !== level) seen.push(next);
        level = next;
      }
      expect(seen).toEqual([]);
      expect(levelAt(edge * 0.9, level)).not.toBe(level);
    }
  });
});

describe("zoomAt", () => {
  it("keeps the place under the pointer", () => {
    const at = { x: 500, y: 100 };
    for (const zoom of [0.7, 1.3, 1.55]) {
      const before = placeAt(view, at);
      const after = placeAt(zoomAt(view, at, zoom), at);
      expect(after.x).toBeCloseTo(before.x);
      expect(after.y).toBeCloseTo(before.y);
    }
  });
  it("stays between the least and the most", () => {
    expect(zoomAt(view, { x: 0, y: 0 }, 100).zoom).toBe(4);
    expect(zoomAt(view, { x: 0, y: 0 }, 0).zoom).toBe(0.02);
  });
});

describe("fit", () => {
  it("shows all of a level, and a small one in its own size", () => {
    const all = fit("files", files.bounds, ROOM);
    const scale = scaleOf(all);
    expect(all.x + files.bounds.w * scale).toBeLessThanOrEqual(ROOM.w + 0.01);
    expect(all.y + files.bounds.h * scale).toBeLessThanOrEqual(ROOM.h + 0.01);
    expect(fit("names", { x: 0, y: 0, w: 200, h: 100 }, ROOM)).toEqual({
      level: "names",
      zoom: 0.4,
      x: 0,
      y: 0,
    });
    expect(fit("files", { x: 0, y: 0, w: 0, h: 0 }, ROOM).zoom).toBe(1);
  });
});

describe("show", () => {
  const rect = { x: 2000, y: 40, w: 176, h: 77 };
  it("leaves the map where it is while the box is in view", () => {
    const at = show(view, rect, ROOM);
    expect(show(at, rect, ROOM)).toEqual(at);
  });
  it("brings a box into view", () => {
    const { x, y } = show(view, rect, ROOM);
    expect(rect.x + x).toBeGreaterThanOrEqual(24);
    expect(rect.x + rect.w + x).toBeLessThanOrEqual(ROOM.w - 24);
    expect(rect.y + y).toBeGreaterThanOrEqual(24);
  });
  it("begins at the edge with what is larger than the canvas", () => {
    expect(show(view, { x: 500, y: 0, w: 3000, h: 50 }, ROOM).x).toBe(24 - 500);
  });
});

describe("another level", () => {
  it("has the same file under the pointer", () => {
    const at = { x: 437, y: 275 };
    const path = fileAt("files", files, placeAt(view, at))!;
    expect(path).not.toBeNull();
    const far = turnTo({ ...view, level: "files", zoom: 0.55 }, files, "names", names, at, ROOM);
    expect(far).toMatchObject({ level: "names", zoom: 0.55 });
    const under = fileAt("names", names, placeAt(far, at))!;
    const start = fileAt("files", files, placeAt({ ...view, zoom: 0.55 }, at))!;
    expect(names.cardOf.get(under)).toBe(names.cardOf.get(start));
  });
  it("shows everything when it has no such file, at a zoom of its own", () => {
    const empty = layoutCode({ files: [], uses: [], room: ROOM });
    const near = turnTo({ ...view, level: "files" }, files, "code", empty, { x: 1, y: 1 }, ROOM);
    expect(near.level).toBe("code");
    expect(levelAt(near.zoom, "code")).toBe("code");
  });
  it("knows where a file stands", () => {
    const path = made.files[7]!;
    const row = rectOf("files", files, path)!;
    expect(fileAt("files", files, { x: row.x + 5, y: row.y + 5 })).toBe(path);
    expect(rectOf("files", files, "nowhere.ts")).toBeNull();
  });
});

describe("the visible part", () => {
  const part = partOf(view, ROOM);
  const { boxes, wires, frames } = visibleFiles(files, part);
  const meets = (r: { x: number; y: number; w: number; h: number }) =>
    r.x <= part.x + part.w && part.x <= r.x + r.w && r.y <= part.y + part.h && part.y <= r.y + r.h;
  it("has every box, row and frame in it, and none far from it", () => {
    expect(boxes.map(({ box }) => box.id)).toEqual(files.boxes.filter(meets).map((box) => box.id));
    expect(boxes.length).toBeLessThan(files.boxes.length);
    for (const { box, rows } of boxes)
      expect(rows).toEqual(
        box.rows.filter((row) => meets({ x: box.x, y: box.y + row.y, w: box.w, h: row.h })),
      );
    expect(frames).toEqual(files.frames.filter(meets));
  });
  it("has every line that runs through it, also one with both ends outside", () => {
    const inside = files.wires.filter(({ points }) =>
      points.slice(1).some((b, i) => {
        const a = points[i]!;
        return meets({
          x: Math.min(a.x, b.x),
          y: Math.min(a.y, b.y),
          w: Math.abs(a.x - b.x),
          h: Math.abs(a.y - b.y),
        });
      }),
    );
    expect(wires).toEqual(inside);
    expect(wires.length).toBeLessThan(files.wires.length);
  });
  it("has a line that only crosses a small part of the map", () => {
    const wire = files.wires.find(({ points: [a, b] }) => a!.y === b!.y && b!.x - a!.x > 100)!;
    const [a] = wire.points;
    const small = { x: a!.x + 40, y: a!.y - 5, w: 20, h: 10 };
    expect(visibleFiles(files, small).wires).toContain(wire);
    expect(visibleFiles(files, { ...small, y: a!.y + 1 }).wires).not.toContain(wire);
  });
  it("is larger by the margin of the canvas, whatever the scale", () => {
    const small = partOf({ ...view, zoom: 0.5 }, ROOM, 100);
    expect(small.w).toBe((ROOM.w + 200) / 0.5);
  });
  it("works for the names too", () => {
    const far = partOf({ level: "names", zoom: 0.4, x: 0, y: 0 }, { w: 300, h: 200 }, 0);
    const seen = visibleNames(names, far);
    expect(seen.cards.length).toBeGreaterThan(0);
    expect(seen.cards.length).toBeLessThan(names.cards.length);
  });
});

it("gives up the free border at the right and below before it draws a map smaller", () => {
  const bounds = { x: 0, y: 0, w: 888, h: 441 };
  expect(fit("files", bounds, { w: 874, h: 551 })).toMatchObject({ zoom: 1, x: 0, y: 0 });
  expect(fit("files", { ...bounds, h: 566 }, { w: 874, h: 551 }).zoom).toBe(1);
  expect(fit("files", bounds, { w: 871, h: 551 }).zoom).toBeCloseTo(871 / 888);
});

describe("moving about", () => {
  const room = { w: 800, h: 500 };
  const at = (more: Partial<View> = {}): View => ({ level: "files", zoom: 1, x: 0, y: 0, ...more });
  const row = { x: 100, y: 100, w: 176, h: 24 };

  it("knows whether something is on the canvas as a whole", () => {
    expect(isSeen(at(), row, room)).toBe(true);
    expect(isSeen(at({ x: -90 }), row, room)).toBe(true);
    expect(isSeen(at({ x: -101 }), row, room)).toBe(false);
    expect(isSeen(at({ y: 377 }), row, room)).toBe(false);
  });
  it("brings something to the middle", () => {
    const view = centre(at({ zoom: 0.8 }), row, room);
    const middle = placeAt(view, { x: 400, y: 250 });
    expect(middle.x).toBeCloseTo(188);
    expect(middle.y).toBeCloseTo(112);
    expect(view.zoom).toBe(0.8);
  });
  it("cuts nothing off in a direction in which everything fits", () => {
    const wide = { x: 0, y: 0, w: 810, h: 900 };
    expect(around(at(), row, wide, room)).toMatchObject({ x: 0, y: 138 });
    expect(around(at(), row, { ...wide, w: 900 }, room)).toEqual(centre(at(), row, room));
  });
  it("begins sheets that do not all fit at the upper edge, or at the marked one", () => {
    const code = { level: "code", zoom: 2.2, x: -70, y: -90 } as const;
    const bounds = { x: 0, y: 0, w: 780, h: 1200 };
    expect(fromTop(code, null, bounds, room)).toMatchObject({ zoom: 2.2, x: 0, y: 0 });
    // One that is seen from there does not move them, however far below the middle it stands.
    expect(fromTop(code, { x: 16, y: 260, w: 408, h: 240 }, bounds, room)).toMatchObject({ y: 0 });
    expect(fromTop(code, { x: 16, y: 560, w: 408, h: 240 }, bounds, room)).toMatchObject({
      y: 24 - 560,
    });
    // The last one is shown with the end of the map at the lower edge.
    expect(fromTop(code, { x: 16, y: 1000, w: 408, h: 180 }, bounds, room)).toMatchObject({
      y: 500 - 1200,
    });
    // One far beside the canvas is brought to its middle.
    const right = fromTop(code, { x: 900, y: 16, w: 408, h: 200 }, { ...bounds, w: 1330 }, room);
    expect(right).toMatchObject({ x: 400 - (900 + 204), y: 0 });
  });
  it("knows how far most of what is on the canvas was moved", () => {
    const part = partOf(view, ROOM, 0);
    const moved = (by: (i: number) => number) => ({
      ...files,
      boxes: files.boxes.map((box, i) => ({ ...box, x: box.x + by(i), y: box.y + 2 * by(i) })),
    });
    const seen = visibleFiles(files, part).boxes.map(({ box }) => files.boxes.indexOf(box));
    expect(seen.length).toBeGreaterThan(4);
    expect(shiftOf("files", files, files, part)).toEqual({ x: 0, y: 0 });
    expect(
      shiftOf(
        "files",
        files,
        moved(() => 7),
        part,
      ),
    ).toEqual({ x: 7, y: 14 });
    // One box that became longer, and everything the person does not see.
    const others = moved((i) => (i === seen[0] || !seen.includes(i) ? 24 : 0));
    expect(shiftOf("files", files, others, part)).toEqual({ x: 0, y: 0 });
  });
  it("leaves the middle of the canvas on the map, however far it is moved", () => {
    const bounds = { x: 0, y: 0, w: 900, h: 600 };
    expect(held(at({ x: -5000, y: 9000 }), bounds, room)).toMatchObject({ x: -500, y: 250 });
    const still = at({ x: -300, y: 20 });
    expect(held(still, bounds, room)).toBe(still);
    const small = { x: 0, y: 0, w: 200, h: 60 };
    expect(held(at(), small, room)).toEqual(at());
    expect(held(at({ x: 900, y: -80 }), small, room)).toMatchObject({ x: 600, y: 0 });
  });
  it("goes from one round zoom to the next, and stops at the ends", () => {
    expect([nextZoom(1, 1), nextZoom(1, -1), nextZoom(0.4, -1)]).toEqual([1.25, 0.8, 0.3]);
    expect(nextZoom(1.07, 1)).toBe(1.25);
    expect(nextZoom(1.07, -1)).toBe(1);
    expect(nextZoom(1.2499, 1)).toBe(1.5);
    expect(nextZoom(ZOOM.most, 1)).toBe(ZOOM.most);
    expect(nextZoom(ZOOM.least, -1)).toBe(ZOOM.least);
  });
  it("is kept at a zoom from which its own level is drawn again", () => {
    for (const [level, zoom] of [
      ["names", 0.62],
      ["files", 0.58],
      ["files", 1.65],
      ["code", 1.55],
    ] as const) {
      const view = atRest(at({ level, zoom, x: 30, y: 40 }), room);
      expect(levelAt(view.zoom, null)).toBe(level);
      expect(Math.abs(view.zoom / zoom - 1)).toBeLessThan(0.09);
    }
    const plain = at({ x: 5 });
    expect(atRest(plain, room)).toBe(plain);
  });
  it("draws another part only when the canvas leaves the drawn one or much of it is not needed", () => {
    const first = drawnPart(at(), room, null);
    expect(drawnPart(at({ x: -60, y: 40 }), room, first)).toBe(first);
    expect(drawnPart(at({ x: -2000 }), room, first)).not.toBe(first);
    expect(drawnPart(at({ zoom: 1.02 }), room, first)).toBe(first);
    expect(drawnPart(at({ zoom: 0.65 }), room, first)).not.toBe(first);
    expect(drawnPart(at({ zoom: 1.6 }), room, partOf(at({ zoom: 0.5 }), room))).not.toBe(first);
  });
});
