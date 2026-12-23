import type { CSSProperties } from "react";
import { Position, type Node, type XYPosition } from "@xyflow/react";
import type { Position as MovePosition } from "../contract";
import { ports, type CardData } from "./model";

export const visibleRows = 4;
export const streamCount = (data: CardData) => Math.max(2, data.streams.length);
export type CardNode = Node<CardData, "card">;

/**
 * Where React Flow puts a card: left and top, not its own `transform`, and no z-index.
 *
 * A card that has a `transform` or a z-index is a stacking context: everything inside it, its
 * ports with their hit discs (hits.ts) too, is drawn and hit-tested as one piece with the card, in
 * the order of the cards. A card drawn later, or a selected one that React Flow lifts to z-index
 * 1000, would then cover the discs of the ports of the cards below it, and a point within 6px of a
 * port would answer to that card. Without a context of their own every port (z-index 1) is above
 * every card, wherever the cards lie. React Flow merges `node.style` last, so these win.
 */
export const cardStyle = ({ x, y }: XYPosition): CSSProperties => ({
  transform: "none",
  zIndex: "auto",
  left: x,
  top: y,
});

// Declare dimensions and handles even off screen, so fitting and edge clipping need no DOM pass.
export function cardNode(data: CardData): CardNode {
  const { feature, rows, compact } = data;
  const { id, x, y, kind, folded } = feature;
  const resolver = kind === "resolver";
  const width = resolver ? 218 : 210;
  const heights = {
    source: 68 + 20 * Math.max(1, Math.min(rows.length, visibleRows)),
    resolver: 158 + 22 * (streamCount(data) - 2),
    gallery: 120,
    check: 108,
    feature: 104,
  };
  const detailHeight = compact || !feature.detail || kind === "feature" ? 0 : 42;
  const height = folded ? (resolver ? 80 : 30) : heights[kind] + detailHeight;
  const handles = cardHandles(data, width);
  return {
    id,
    type: "card",
    position: { x, y },
    style: cardStyle({ x, y }),
    data,
    width,
    height,
    measured: { width, height },
    handles,
    // The label names the group. Without a role the label would be ignored.
    ariaRole: "group",
    ariaLabel: `${feature.title}, ${kind}${folded ? ", folded" : ""}`,
  };
}

export function cardHandles({ feature: { kind, folded } }: CardData, width: number) {
  const resolver = kind === "resolver";
  return (["input", "output"] as const).flatMap((direction) =>
    Object.keys(ports[kind][direction]).map((name, i) => {
      const input = direction === "input";
      const center = resolver ? (folded ? 10 + i * 20 : 45 + i * 22) : folded ? 15 : 44;
      return {
        id: name,
        type: input ? ("target" as const) : ("source" as const),
        position: input ? Position.Left : Position.Right,
        x: (input ? 0 : width) - 4,
        y: center - 4,
        width: 8,
        height: 8,
      };
    }),
  );
}

export type Guide = { axis: "x" | "y"; at: number; start: number; end: number };
type Box = { id: string; position: XYPosition; width?: number; height?: number };

export function align(nodes: Box[], anchor: Box, moving: Box[], threshold: number) {
  const exclude = new Set(moving.map((n) => n.id));
  const offset = { x: 0, y: 0 };
  const guides: Guide[] = [];
  if (threshold > 0) {
    // Snap a single reference card and apply the same delta to the whole selection.
    for (const axis of ["x", "y"] as const) {
      const cross = axis === "x" ? "y" : "x";
      const extent = axis === "x" ? "width" : "height";
      const length = axis === "x" ? "height" : "width";
      let distance = threshold;
      let match: Guide | undefined;
      for (const node of nodes) {
        if (exclude.has(node.id)) continue;
        for (const factor of [0, 0.5, 1]) {
          const at = node.position[axis] + factor * (node[extent] ?? 0);
          const delta = at - anchor.position[axis] - factor * (anchor[extent] ?? 0);
          if (Math.abs(delta) >= distance) continue;
          distance = Math.abs(delta);
          offset[axis] = delta;
          match = {
            axis,
            at,
            start: Math.min(node.position[cross], anchor.position[cross]) - 12,
            end:
              Math.max(
                node.position[cross] + (node[length] ?? 0),
                anchor.position[cross] + (anchor[length] ?? 0),
              ) + 12,
          };
        }
      }
      if (match) guides.push(match);
    }
  }
  const positions: MovePosition[] = moving.map(({ id, position }) => ({
    id,
    x: position.x + offset.x,
    y: position.y + offset.y,
  }));
  return { positions, guides };
}

/** The host stores whole numbers. Round once, so the last frame shows what is sent. */
export function wholePositions(positions: MovePosition[]): MovePosition[] {
  return positions.map(({ id, x, y }) => ({ id, x: Math.round(x), y: Math.round(y) }));
}
