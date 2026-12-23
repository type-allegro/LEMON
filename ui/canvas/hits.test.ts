// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Feature, NodeKind } from "../contract";
import { cardNode, cardStyle } from "./geometry";
import {
  PortHits,
  nearestPort,
  overlap,
  portCells,
  portKey,
  portPoints,
  portPolygons,
  portRadius,
  reach,
  separation,
  type Corner,
  type PortPoint,
} from "./hits";
import type { CardData } from "./model";

function card(kind: NodeKind, id: string, x: number, y: number, folded = false) {
  const feature: Feature = { id, kind, title: id, detail: "", x, y, folded };
  const data: CardData = {
    feature,
    labels: { bucket: "B", key: "K", variant: "V", originals: "files", groups: "sets" },
    records: [],
    incoming: [],
    rows: [],
    streams: [],
    variants: [],
    collisions: new Set(),
    compact: true,
  };
  return cardNode(data);
}

function inside(polygon: Corner[], x: number, y: number) {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]!;
    const [xj, yj] = polygon[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

describe("portRadius", () => {
  it("keeps at least the reach on the screen at every zoom the canvas allows", () => {
    for (const zoom of [0.01, 0.05, 0.16, 0.3, 0.5, 0.65, 1]) {
      const radius = portRadius(zoom);
      expect(radius * zoom).toBeGreaterThanOrEqual(reach - 1e-9);
      // 6 screen pixels is what the contract promises; the reach adds a little for the rounding.
      expect(radius * zoom).toBeGreaterThanOrEqual(6);
    }
  });

  it("never drops below the dot itself, however far the view is zoomed in", () => {
    expect(portRadius(3)).toBe(4);
    expect(portRadius(2)).toBe(4);
    expect(portRadius(1.5)).toBeGreaterThan(4);
    expect(portRadius(1)).toBeCloseTo(reach, 9);
  });

  it("does not divide by zero", () => {
    expect(Number.isFinite(portRadius(0))).toBe(true);
  });
});

describe("portPoints", () => {
  it("puts inputs on the left edge and outputs on the right edge, at the middle of each dot", () => {
    const resolver = card("resolver", "pair", 100, 200);
    const points = Object.fromEntries(portPoints([resolver]).map((p) => [p.key, p]));
    const input = points[portKey("pair", "target", "in0")]!;
    const output = points[portKey("pair", "source", "groups")]!;
    expect(input).toMatchObject({ x: 100, y: 200 + 45 });
    expect(output).toMatchObject({ x: 100 + 218, y: 200 + 45 });
    expect(points[portKey("pair", "target", "in1")]!.y - input.y).toBe(22);
  });

  it("follows a card that is being dragged", () => {
    const source = card("source", "a", 0, 0);
    const [still] = portPoints([source]);
    const [moved] = portPoints([source], new Map([["a", { x: 30, y: -10 }]]));
    expect(moved!.x - still!.x).toBe(30);
    expect(moved!.y - still!.y).toBe(-10);
  });

  it("gives every port of every kind its own key", () => {
    const kinds: NodeKind[] = ["source", "resolver", "gallery", "check", "feature"];
    const points = portPoints(kinds.map((kind, i) => card(kind, kind + i, i * 300, 0)));
    expect(new Set(points.map((p) => p.key)).size).toBe(points.length);
  });
});

describe("portPolygons", () => {
  const r = 10;
  const at = (key: string, x: number, y: number): PortPoint => ({ key, x, y });

  it("leaves a port without a neighbour in reach alone", () => {
    const cells = portPolygons([at("a", 0, 0), at("b", 20, 0), at("c", 200, 200)], r);
    expect(cells.size).toBe(0);
  });

  it("cuts two close ports at the line half way", () => {
    const cells = portPolygons([at("a", 0, 0), at("b", 8, 0)], r);
    expect(cells.get("a")!.every(([x]) => x <= 4 + 1e-9)).toBe(true);
    expect(cells.get("b")!.every(([x]) => x >= -4 - 1e-9)).toBe(true);
    expect(inside(cells.get("a")!, 3, 0)).toBe(true);
    expect(inside(cells.get("a")!, 5, 0)).toBe(false);
  });

  it("gives every point within the radius of a port to the nearest port", () => {
    // Ports in a column as on a card (22 apart), another card's ports beside them, and a pair
    // that sits on a slant. The radius is far larger than the spacing, as at a small zoom.
    const points: PortPoint[] = [
      at("in0", 0, 0),
      at("in1", 0, 22),
      at("in2", 0, 44),
      at("out0", 218, 0),
      at("out1", 218, 22),
      at("far0", 60, 10),
      at("far1", 70, 31),
      at("same", 5, 5),
    ];
    const radius = 60;
    const cells = portPolygons(points, radius);
    let tested = 0;
    for (let x = -80; x <= 130; x += 3.7)
      for (let y = -70; y <= 120; y += 3.1) {
        let nearest = points[0]!;
        let best = Infinity;
        let next = Infinity;
        for (const p of points) {
          const d = Math.hypot(p.x - x, p.y - y);
          if (d < best) [next, best, nearest] = [best, d, p];
          else if (d < next) next = d;
        }
        // On the line half way between two ports both are nearest.
        if (best >= radius - 1e-6 || next - best < 1e-6) continue;
        // The ports whose cell holds the point, among those whose disc reaches it.
        const owners = points.filter((p) => {
          if (Math.hypot(p.x - x, p.y - y) >= radius) return false;
          const cell = cells.get(p.key);
          return cell ? inside(cell, x - p.x, y - p.y) : true;
        });
        expect(
          owners.map((p) => p.key),
          `at ${x},${y}`,
        ).toEqual([nearest.key]);
        tested += 1;
      }
    expect(tested).toBeGreaterThan(300);
  });

  it("does not cut apart ports that are closer than the gap", () => {
    const cells = portPolygons([at("a", 0, 0), at("b", 3, 0), at("c", 8, 0)], r, 4);
    // a and b are 3 apart, closer than the gap: only c cuts them, and they cut c.
    expect(cells.get("a")!.every(([x]) => x <= 4 + 1e-9)).toBe(true);
    expect(inside(cells.get("a")!, 3.5, 0)).toBe(true);
    expect(portPolygons([at("a", 0, 0), at("b", 3, 0)], r, 4).size).toBe(0);
  });

  it("gives a place that two ports share to the first of them only", () => {
    const cells = portPolygons([at("a", 5, 5), at("b", 5, 5), at("c", 60, 60)], r);
    expect(cells.get("a")).toBeUndefined();
    expect(cells.get("b")).toEqual([]);
  });

  it("finds neighbours across the cells of its lookup grid, also at negative coordinates", () => {
    const cells = portPolygons([at("a", -0.5, -0.5), at("b", 0.5, 0.5)], r);
    expect([...cells.keys()].sort()).toEqual(["a", "b"]);
  });

  it("stays quick with a thousand cards squeezed into a few pixels", () => {
    const points: PortPoint[] = [];
    for (let i = 0; i < 3000; i += 1)
      points.push(at("p" + i, (i % 60) * 190, Math.floor(i / 60) * 120));
    // The smallest zoom: the radius is 625 canvas pixels, a hundred ports fall inside it.
    const started = performance.now();
    const cells = portPolygons(points, portRadius(0.01));
    expect(cells.size).toBe(points.length);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe("portCells", () => {
  it("writes a polygon in pixels from the corner of the disc, and an empty clip for a lost place", () => {
    const cells = portCells(
      [
        { key: "a", x: 0, y: 0 },
        { key: "b", x: 8, y: 0 },
        { key: "c", x: 0, y: 0 },
      ],
      10,
    );
    expect(cells.get("a")).toMatch(/^polygon\(\d+(\.\d+)?px \d+(\.\d+)?px,/);
    expect(cells.get("c")).toBe("inset(50%)");
  });
});

describe("PortHits", () => {
  const port = () => document.createElement("div");
  const cell = (el: HTMLElement) => el.style.getPropertyValue("--bc-cell");
  const reachOf = (el: HTMLElement) => el.style.getPropertyValue("--bc-reach");

  it("styles a port that registers after the cells were made", () => {
    const hits = new PortHits();
    hits.replace(new Map([["k", "inset(50%)"]]));
    const el = port();
    hits.attach("k")(el);
    expect(cell(el)).toBe("inset(50%)");
    hits.dispose();
  });

  it("changes and clears only what differs", () => {
    const hits = new PortHits();
    const a = port();
    const b = port();
    hits.attach("a")(a);
    hits.attach("b")(b);
    hits.replace(
      new Map([
        ["a", "one"],
        ["b", "two"],
      ]),
    );
    hits.flush();
    expect(cell(a)).toBe("one");
    hits.replace(new Map([["a", "three"]]));
    hits.flush();
    expect(cell(a)).toBe("three");
    expect(cell(b)).toBe("");
    hits.dispose();
  });

  it("gives the same function for the same key and forgets an element that unmounts", () => {
    const hits = new PortHits();
    expect(hits.attach("k")).toBe(hits.attach("k"));
    const el = port();
    hits.attach("k")(el);
    hits.attach("k")(null);
    hits.replace(new Map([["k", "x"]]));
    hits.flush();
    expect(cell(el)).toBe("");
    hits.dispose();
  });

  it("sizes the ports that exist and the ones that register later", () => {
    const hits = new PortHits();
    const early = port();
    hits.attach("a")(early);
    hits.resize(26);
    hits.flush();
    expect(reachOf(early)).toBe("26px");
    const late = port();
    hits.attach("b")(late);
    expect(reachOf(late)).toBe("26px");
    hits.resize(40);
    hits.flush();
    expect(reachOf(early)).toBe("40px");
    expect(reachOf(late)).toBe("40px");
    hits.dispose();
  });

  it("writes a few ports per frame, not all at once", () => {
    const hits = new PortHits();
    const els = Array.from({ length: 1000 }, port);
    els.forEach((el, i) => hits.attach("p" + i)(el));
    hits.resize(30);
    hits.flush(400);
    expect(els.filter((el) => reachOf(el)).length).toBe(400);
    hits.flush(400);
    hits.flush(400);
    expect(els.every((el) => reachOf(el) === "30px")).toBe(true);
    hits.dispose();
  });

  it("clears the cell of a port that is registered again without one", () => {
    const hits = new PortHits();
    const el = port();
    el.style.setProperty("--bc-cell", "stale");
    hits.attach("k")(el);
    expect(cell(el)).toBe("");
  });
});

describe("separation and overlap", () => {
  const at = (key: string, x: number, y: number): PortPoint => ({ key, x, y });

  it("cuts apart ports that are a fraction of a screen pixel apart, down to the ones that are one", () => {
    // The ports of a resolver are 22 canvas pixels apart: at 1% zoom a fifth of a screen pixel.
    const zoom = 0.01;
    const column = [at("in0", 0, 0), at("in1", 0, 22), at("in2", 0, 44), at("in3", 0, 66)];
    const cells = portPolygons(column, portRadius(zoom), separation / zoom);
    expect([...cells.keys()].sort()).toEqual(["in0", "in1", "in2", "in3"]);
    // A point 4 canvas pixels from in1, between in1 and in2, belongs to in1 alone.
    const owners = column.filter((p) => inside(cells.get(p.key)!, 0 - p.x, 26 - p.y));
    expect(owners.map((p) => p.key)).toEqual(["in1"]);
    // Two ports at one place are not cut: nothing can tell them apart.
    expect(portPolygons([at("a", 5, 5), at("b", 5.0001, 5)], 40, separation / zoom).size).toBe(0);
  });

  it("lets two cells overlap by the given amount, so no hair lies between them", () => {
    const touching = portPolygons([at("a", 0, 0), at("b", 8, 0)], 10);
    const reaching = portPolygons([at("a", 0, 0), at("b", 8, 0)], 10, 0, 0.5);
    // On the line half way both cells hold the point, never neither.
    expect(inside(reaching.get("a")!, 4, 1)).toBe(true);
    expect(inside(reaching.get("b")!, 4 - 8, 1)).toBe(true);
    // The cells that only touch each other leave that line to rounding.
    expect(touching.get("a")!.every(([x]) => x <= 4 + 1e-9)).toBe(true);
    expect(reaching.get("a")!.every(([x]) => x <= 4.5 + 1e-9)).toBe(true);
    // The strip is a fraction of a screen pixel: 0.1 pixel at the zoom it is placed for.
    expect(overlap).toBeLessThanOrEqual(0.25);
    // A point farther than the overlap past the line is still the other port's alone.
    expect(inside(reaching.get("a")!, 4.6, 0)).toBe(false);
  });

  it("covers every point of the disc of a port, whatever the zoom, with no place that answers to none", () => {
    // Ports as they lie on the cards of a project: columns of resolver ports and the ports of a
    // card beside them, at the zooms between Fit and the smallest.
    const points: PortPoint[] = [];
    for (let i = 0; i < 4; i += 1) points.push(at("in" + i, 350, 163 + i * 22));
    points.push(at("groups", 568, 163), at("issues", 568, 185));
    points.push(at("source", 665, 336), at("check", 700, 304), at("gallery", 700, 44));
    for (const zoom of [0.01, 0.03, 0.1, 0.177, 0.3, 0.5, 1]) {
      const radius = portRadius(zoom);
      const cells = portPolygons(points, radius, separation / zoom, overlap / zoom);
      for (const p of points) {
        // Walk a ring and a line toward the nearest other port, in steps of a fifth of a pixel.
        for (let k = 0; k < 48; k += 1) {
          const angle = (k / 48) * Math.PI * 2;
          for (const screen of [0.5, 2, 4, 6]) {
            const x = p.x + (Math.cos(angle) * screen) / zoom;
            const y = p.y + (Math.sin(angle) * screen) / zoom;
            const owners = points.filter((o) => {
              if (Math.hypot(o.x - x, o.y - y) > radius) return false;
              const cell = cells.get(o.key);
              return cell ? inside(cell, x - o.x, y - o.y) : true;
            });
            expect(owners.length, `zoom ${zoom} at ${x},${y}`).toBeGreaterThan(0);
            // The nearest port is one of them (the overlap lets a second one in near the line).
            const best = Math.min(...points.map((o) => Math.hypot(o.x - x, o.y - y)));
            const nearest = points.filter((o) => Math.hypot(o.x - x, o.y - y) <= best + 1e-9);
            expect(
              owners.some((o) => nearest.includes(o)),
              `zoom ${zoom} at ${x},${y}`,
            ).toBe(true);
          }
        }
      }
    }
  });
});

describe("nearestPort", () => {
  const ports = [
    { id: "a", x: 0, y: 0 },
    { id: "b", x: 4, y: 0 },
    { id: "c", x: 0, y: 5 },
  ];

  it("gives the nearest port within the reach, and nothing beyond it", () => {
    expect(nearestPort(ports, { x: 3, y: 0 }, 6)?.id).toBe("b");
    expect(nearestPort(ports, { x: 1, y: 0 }, 6)?.id).toBe("a");
    expect(nearestPort(ports, { x: 20, y: 20 }, 6)).toBeUndefined();
  });

  it("skips the ports that are not accepted, even when they are nearer", () => {
    // The cable can only end on a port that matches: a is nearest, b is the nearest that matches.
    expect(nearestPort(ports, { x: 1, y: 0 }, 6, (p) => p.id !== "a")?.id).toBe("b");
    expect(nearestPort(ports, { x: 1, y: 0 }, 3.5, (p) => p.id === "c")).toBeUndefined();
    expect(nearestPort(ports, { x: 1, y: 0 }, 6, () => false)).toBeUndefined();
  });

  it("takes the first of two ports that are equally near", () => {
    expect(nearestPort(ports, { x: 2, y: 0 }, 6)?.id).toBe("a");
  });
});

describe("where the cards put their ports", () => {
  const css = readFileSync(join(process.cwd(), "ui", "canvas", "canvas.css"), "utf8");

  it("gives a card its own place by left and top, with no transform and no z-index", () => {
    const resolver = card("resolver", "pair", 350, 118);
    expect(resolver.style).toEqual({ transform: "none", zIndex: "auto", left: 350, top: 118 });
    expect(cardStyle({ x: -4, y: 7.5 })).toEqual({
      transform: "none",
      zIndex: "auto",
      left: -4,
      top: 7.5,
    });
  });

  it("does not move the ports with a border on the small card", () => {
    // A border on a card moves the padding box the ports are placed against: every input port would
    // sit that many canvas pixels inside the card, away from where portPoints puts its hit area.
    const block = /\.bc-tiny\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    const tiny = block.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(tiny).toContain("box-shadow");
    expect(tiny).not.toMatch(/border|padding/);
  });

  it("draws every port above the selected card, which is above the other cards", () => {
    const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const port = Number(/\.bc-port\s*\{\s*z-index:\s*(\d+)/.exec(plain)?.[1]);
    const selected = Number(
      /&\.bc-lift \.react-flow__node\.selected \.bc-card\s*\{\s*z-index:\s*(\d+)/.exec(plain)?.[1],
    );
    expect(selected).toBeGreaterThan(0);
    expect(port).toBeGreaterThan(selected);
  });
});

describe("PortHits, a few ports", () => {
  it("writes a small number of ports at once, not on a later frame", () => {
    const hits = new PortHits();
    const el = document.createElement("div");
    hits.attach("k")(el);
    hits.resize(26);
    // No flush and no frame: the size is already there for a pointer that lands right now.
    expect(el.style.getPropertyValue("--bc-reach")).toBe("26px");
    hits.replace(new Map([["k", "inset(50%)"]]));
    expect(el.style.getPropertyValue("--bc-cell")).toBe("inset(50%)");
    hits.replace(new Map());
    expect(el.style.getPropertyValue("--bc-cell")).toBe("");
    hits.dispose();
  });
});
