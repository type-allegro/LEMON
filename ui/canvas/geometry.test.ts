import { Position } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import type { Feature, NodeKind } from "../contract";
import { align, cardHandles, cardNode, streamCount, visibleRows, wholePositions } from "./geometry";
import { ports, type CardData } from "./model";
import type { Item } from "../contract";

function data(
  kind: NodeKind,
  extra: Partial<CardData> = {},
  feature: Partial<Feature> = {},
): CardData {
  return {
    feature: { id: "n", kind, title: "Title", detail: "", x: 10, y: 20, folded: false, ...feature },
    labels: {
      bucket: "Bucket",
      key: "Key",
      variant: "Variant",
      originals: "files",
      groups: "sets",
    },
    records: [],
    incoming: [],
    rows: [],
    streams: [],
    variants: [],
    collisions: new Set(),
    compact: true,
    ...extra,
  };
}
const rows = (n: number): Item[] =>
  Array.from({ length: n }, (_, i) => ({
    id: "i" + i,
    source: "s",
    bucket: "A",
    key: "k" + i,
    variant: "X",
  }));
const kinds: NodeKind[] = ["source", "resolver", "gallery", "check", "feature"];

describe("cardNode", () => {
  it("declares width, position, measured size and an accessible name", () => {
    for (const kind of kinds) {
      const node = cardNode(data(kind));
      expect(node.id).toBe("n");
      expect(node.type).toBe("card");
      expect(node.position).toEqual({ x: 10, y: 20 });
      expect(node.width).toBe(kind === "resolver" ? 218 : 210);
      expect(node.measured).toEqual({ width: node.width, height: node.height });
      expect(node.ariaLabel).toBe(`Title, ${kind}`);
    }
  });

  it("sizes an unfolded card by kind", () => {
    const heights = Object.fromEntries(kinds.map((k) => [k, cardNode(data(k)).height]));
    expect(heights).toEqual({ source: 88, resolver: 158, gallery: 120, check: 108, feature: 104 });
  });

  it("grows a source by one line per row up to the visible limit", () => {
    expect(cardNode(data("source", { rows: rows(0) })).height).toBe(88);
    expect(cardNode(data("source", { rows: rows(1) })).height).toBe(88);
    expect(cardNode(data("source", { rows: rows(3) })).height).toBe(68 + 60);
    expect(cardNode(data("source", { rows: rows(visibleRows) })).height).toBe(
      68 + 20 * visibleRows,
    );
    expect(cardNode(data("source", { rows: rows(visibleRows + 30) })).height).toBe(
      68 + 20 * visibleRows,
    );
  });

  it("grows a resolver by one line per stream beyond two", () => {
    expect(streamCount(data("resolver"))).toBe(2);
    const streams = ["a", "b", "c", "d"];
    expect(streamCount(data("resolver", { streams }))).toBe(4);
    expect(cardNode(data("resolver", { streams: streams.slice(0, 3) })).height).toBe(158 + 22);
    expect(cardNode(data("resolver", { streams })).height).toBe(158 + 44);
  });

  it("adds room for the description unless compact, folded or a feature", () => {
    const detail = { detail: "Some description" };
    expect(cardNode(data("check", { compact: false }, detail)).height).toBe(108 + 42);
    expect(cardNode(data("check", { compact: true }, detail)).height).toBe(108);
    expect(cardNode(data("check", { compact: false }, { detail: "" })).height).toBe(108);
    expect(cardNode(data("feature", { compact: false }, detail)).height).toBe(104);
    expect(cardNode(data("resolver", { compact: false }, detail)).height).toBe(158 + 42);
  });

  it("collapses a folded card to its header, or a resolver to its summary", () => {
    for (const kind of kinds) {
      const node = cardNode(
        data(kind, { compact: false }, { folded: true, detail: "Some description" }),
      );
      expect(node.height).toBe(kind === "resolver" ? 80 : 30);
      expect(node.ariaLabel).toBe(`Title, ${kind}, folded`);
    }
  });

  it("does not depend on any DOM measurement", () => {
    const node = cardNode(data("gallery"));
    expect(node.measured?.height).toBe(node.height);
    expect(node.handles?.length).toBe(1);
  });
});

describe("cardHandles", () => {
  it("creates one handle per port with the declared direction", () => {
    for (const kind of kinds) {
      const handles = cardHandles(data(kind), 210);
      const inputs = handles.filter((h) => h.type === "target").map((h) => h.id);
      const outputs = handles.filter((h) => h.type === "source").map((h) => h.id);
      expect(inputs).toEqual(Object.keys(ports[kind].input));
      expect(outputs).toEqual(Object.keys(ports[kind].output));
      for (const h of handles) {
        expect(h.position).toBe(h.type === "target" ? Position.Left : Position.Right);
        expect(h.width).toBe(8);
        expect(h.height).toBe(8);
      }
    }
  });

  it("puts inputs on the left edge and outputs on the right edge", () => {
    const handles = cardHandles(data("resolver"), 218);
    for (const h of handles) expect(h.x).toBe(h.type === "target" ? -4 : 214);
  });

  it("centres a plain card's port on its body and a folded card's on its header", () => {
    expect(cardHandles(data("source"), 210)[0]!.y).toBe(44 - 4);
    expect(cardHandles(data("source", {}, { folded: true }), 210)[0]!.y).toBe(15 - 4);
    expect(cardHandles(data("feature", {}, { folded: true }), 210).map((h) => h.y)).toEqual([
      11, 11,
    ]);
  });

  it("spaces resolver ports and keeps them inside the card when folded or not", () => {
    const open = cardHandles(data("resolver"), 218);
    expect(open.filter((h) => h.type === "target").map((h) => h.y)).toEqual([41, 63, 85, 107]);
    expect(open.filter((h) => h.type === "source").map((h) => h.y)).toEqual([41, 63]);
    const folded = cardHandles(data("resolver", {}, { folded: true }), 218);
    expect(folded.filter((h) => h.type === "target").map((h) => h.y)).toEqual([6, 26, 46, 66]);
    const height = cardNode(data("resolver", {}, { folded: true })).height!;
    for (const h of folded) expect(h.y + h.height!).toBeLessThanOrEqual(height);
  });

  it("keeps every handle of every card inside the card", () => {
    for (const kind of kinds)
      for (const folded of [false, true]) {
        const node = cardNode(
          data(kind, { streams: ["a", "b", "c", "d"], rows: rows(9) }, { folded }),
        );
        for (const h of node.handles!) {
          expect(h.y).toBeGreaterThanOrEqual(0);
          expect(h.y + h.height!).toBeLessThanOrEqual(node.height!);
        }
      }
  });
});

describe("align", () => {
  const box = (id: string, x: number, y: number, width = 100, height = 50) => ({
    id,
    position: { x, y },
    width,
    height,
  });

  it("changes nothing and draws no guide when the threshold is zero", () => {
    const anchor = box("m", 101, 201);
    const result = align([box("a", 100, 200), anchor], anchor, [anchor], 0);
    expect(result.positions).toEqual([{ id: "m", x: 101, y: 201 }]);
    expect(result.guides).toEqual([]);
  });

  it("snaps to the nearest edge or centre inside the threshold and draws a guide", () => {
    const anchor = box("m", 103, 400);
    const result = align([box("a", 100, 0), anchor], anchor, [anchor], 4);
    expect(result.positions).toEqual([{ id: "m", x: 100, y: 400 }]);
    expect(result.guides).toEqual([{ axis: "x", at: 100, start: -12, end: 462 }]);
  });

  it("aligns both axes independently", () => {
    const anchor = box("m", 102, 198);
    const result = align([box("a", 100, 200), anchor], anchor, [anchor], 4);
    expect(result.positions).toEqual([{ id: "m", x: 100, y: 200 }]);
    expect(result.guides.map((g) => g.axis)).toEqual(["x", "y"]);
  });

  it("matches centres and far edges, not only near edges", () => {
    const target = box("a", 0, 0, 200, 100);
    const centre = box("m", 52, 500, 100, 50);
    expect(align([target, centre], centre, [centre], 4).positions[0]!.x).toBe(50);
    const far = box("m", 98, 500, 100, 50);
    expect(align([target, far], far, [far], 4).positions[0]!.x).toBe(100);
    expect(align([target, far], far, [far], 4).guides[0]!.at).toBe(200);
  });

  it("chooses the closest candidate when several are in range", () => {
    const anchor = box("m", 105, 500);
    const result = align([box("a", 100, 0), box("b", 107, 100), anchor], anchor, [anchor], 8);
    expect(result.positions[0]!.x).toBe(107);
  });

  it("does not snap at or beyond the threshold", () => {
    const anchor = box("m", 104, 500);
    expect(align([box("a", 100, 0), anchor], anchor, [anchor], 4).positions[0]!.x).toBe(104);
    expect(align([box("a", 100, 0), anchor], anchor, [anchor], 4).guides).toEqual([]);
  });

  it("moves a whole selection by the anchor's delta and ignores its own members", () => {
    const anchor = box("m", 103, 400);
    const mate = box("n", 203, 440);
    const result = align([box("a", 100, 0), anchor, mate], anchor, [anchor, mate], 4);
    expect(result.positions).toEqual([
      { id: "m", x: 100, y: 400 },
      { id: "n", x: 200, y: 440 },
    ]);
    const alone = align([anchor, mate], anchor, [anchor, mate], 4);
    expect(alone.positions).toEqual([
      { id: "m", x: 103, y: 400 },
      { id: "n", x: 203, y: 440 },
    ]);
    expect(alone.guides).toEqual([]);
  });

  it("treats a node without a size as a point and does not return NaN", () => {
    const anchor = { id: "m", position: { x: 3, y: 90 } };
    const result = align([{ id: "a", position: { x: 0, y: 0 } }, anchor], anchor, [anchor], 4);
    expect(result.positions).toEqual([{ id: "m", x: 0, y: 90 }]);
    expect(result.guides.every((g) => Number.isFinite(g.at + g.start + g.end))).toBe(true);
  });

  it("spans the guide across both boxes with a margin", () => {
    const anchor = box("m", 100, 300, 100, 50);
    const result = align([box("a", 100, 0, 100, 40), anchor], anchor, [anchor], 4);
    expect(result.guides).toEqual([{ axis: "x", at: 100, start: -12, end: 362 }]);
  });
});

describe("wholePositions", () => {
  it("rounds every coordinate to a whole number and keeps the ids", () => {
    expect(
      wholePositions([
        { id: "a", x: 10.4, y: -3.5 },
        { id: "b", x: 0.5, y: 99.99 },
      ]),
    ).toEqual([
      { id: "a", x: 10, y: -3 },
      { id: "b", x: 1, y: 100 },
    ]);
  });
});

describe("cardNode roles", () => {
  it("names each card as a group so its label is read", () => {
    const node = cardNode(data("source", {}, { title: "Camera" }));
    expect(node.ariaRole).toBe("group");
    expect(node.ariaLabel).toBe("Camera, source");
  });
});
