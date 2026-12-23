import type { Edit, Feature, ProjectState } from "../contract";
import { cardNode } from "../canvas/geometry";
import { cardData, indexBlueprint } from "../canvas/model";

/** The least space between a new card and any card that is already there, in blueprint pixels. */
export const cardGap = 16;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Point {
  x: number;
  y: number;
}

/** True when a card of `size` with its top left corner at `at` keeps `gap` pixels from every box. */
function clear(boxes: readonly Box[], size: Pick<Box, "width" | "height">, at: Point, gap: number) {
  return boxes.every(
    (b) =>
      at.x + size.width + gap <= b.x ||
      b.x + b.width + gap <= at.x ||
      at.y + size.height + gap <= b.y ||
      b.y + b.height + gap <= at.y,
  );
}

/**
 * Where a new card of `size` goes: at `want` when that place is free, otherwise at the free place
 * nearest to it. Free means at least `gap` pixels from every box, so no two cards touch. The
 * nearest free place always has one edge against the gap of some box (or lies at `want` on the
 * other axis), so those are the only places that need looking at. They are tried by distance, in
 * growing rings, so a crowded canvas costs little.
 */
export function freePlace(
  boxes: readonly Box[],
  size: Pick<Box, "width" | "height">,
  want: Point,
  gap = cardGap,
): Point {
  const origin = { x: Math.round(want.x), y: Math.round(want.y) };
  if (clear(boxes, size, origin, gap)) return origin;
  const xs = new Set([origin.x]);
  const ys = new Set([origin.y]);
  for (const b of boxes) {
    xs.add(b.x - gap - size.width).add(b.x + b.width + gap);
    ys.add(b.y - gap - size.height).add(b.y + b.height + gap);
  }
  const far = Math.max(
    ...boxes.flatMap((b) => [
      Math.abs(b.x - origin.x) + b.width + size.width,
      Math.abs(b.y - origin.y) + b.height + size.height,
    ]),
  );
  for (let radius = 512; ; radius *= 2) {
    const near = (values: Set<number>, at: number) =>
      [...values].filter((v) => Math.abs(v - at) <= radius);
    const candidates: (Point & { d: number })[] = [];
    for (const x of near(xs, origin.x))
      for (const y of near(ys, origin.y))
        candidates.push({ x, y, d: Math.hypot(x - origin.x, y - origin.y) });
    candidates.sort((a, b) => a.d - b.d || a.y - b.y || a.x - b.x);
    for (const c of candidates) {
      if (c.d > radius) break;
      if (clear(boxes, size, c, gap)) return { x: c.x, y: c.y };
    }
    // Beyond every card nothing is in the way, so the last ring always finds the place.
    if (radius > 2 * far + 4 * cardGap) return { x: origin.x, y: origin.y };
  }
}

/**
 * The place for a new node: where it would go (`node.x`, `node.y`) when that is free, otherwise the
 * nearest free place. Sizes are the ones the canvas draws, at each node's fold state and at the
 * current density. Positions are presentation only.
 */
export function placeNode(project: ProjectState, node: Feature, compact: boolean): Point {
  const blueprint = { ...project.blueprint, nodes: [...project.blueprint.nodes, node] };
  const cards = cardData(blueprint, indexBlueprint(blueprint), project.evaluation, "", compact).map(
    cardNode,
  );
  const added = cards.pop();
  const boxes = cards.map((c): Box => ({
    x: c.position.x,
    y: c.position.y,
    width: c.width ?? 0,
    height: c.height ?? 0,
  }));
  return freePlace(
    boxes,
    { width: added?.width ?? 0, height: added?.height ?? 0 },
    { x: node.x, y: node.y },
  );
}

/** The same edit with a new node moved to a free place. Any other edit is returned as it is. */
export function placed(project: ProjectState | null, edit: Edit, compact: boolean): Edit {
  if (edit.op !== "addNode" || !project) return edit;
  return { ...edit, node: { ...edit.node, ...placeNode(project, edit.node, compact) } };
}
