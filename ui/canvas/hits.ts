import type { CardNode } from "./geometry";

/**
 * Where a pointer can grab a port.
 *
 * A port is a dot 8 canvas pixels wide. At the zoom that fits a whole project into a small window
 * it is two screen pixels wide, so the dot alone cannot be hit. Each port therefore also answers
 * to a disc around its centre whose radius on the screen never drops below `reach`. The disc is
 * drawn by CSS (the `::before` of the port), sized in canvas pixels by the variable `--bc-reach`
 * that `PortHits.resize` keeps equal to the diameter at the current zoom.
 *
 * Discs of two ports overlap when the ports are closer than twice the radius. The browser then
 * gives the overlap to the one drawn last, not to the nearer one. `portCells` cuts every disc at
 * the line half way to each port that is close enough, so a point always belongs to the nearest
 * port. A cell is a CSS clip path; a port that has no neighbour in reach has none.
 *
 * The ports are drawn above every card (see `cardStyle` in geometry.ts) and sit exactly on the edge
 * of their card at every level of detail, so the centres that `portPoints` computes are the
 * centres on the screen.
 */

/** Screen pixels around a port's centre that always answer to the port. */
export const reach = 6.5;
/**
 * Screen pixels between two ports below which they are not cut apart. Ports that close lie at one
 * place for any pointer, and a cell for each would cost more than it answers. It is far below a
 * pixel: at the smallest zoom the four inputs of a resolver are a fifth of a pixel apart and are
 * still cut, so the one nearest to the pointer answers as far as the browser can tell (it tests a
 * device pixel, so two ports within a pixel of each other may swap places for a point between them).
 */
export const separation = 0.05;
/** Screen pixels by which the cells of two ports overlap, so that no hair lies between them. */
export const overlap = 0.1;
/** The dot itself: half of its 8 canvas pixels. A disc smaller than the dot adds nothing. */
const dot = 4;

/** The radius of the disc in canvas pixels at this zoom. */
export function portRadius(zoom: number) {
  return Math.max(reach / Math.max(zoom, 1e-6), dot);
}

export interface PortPoint {
  key: string;
  x: number;
  y: number;
}

/** The key under which a port's element registers. */
export const portKey = (node: string, type: string, port: string) =>
  node + "\u001f" + type + "\u001f" + port;

/** The centre of every port of the given cards in canvas coordinates. */
export function portPoints(
  nodes: readonly CardNode[],
  moved?: ReadonlyMap<string, { x: number; y: number }>,
): PortPoint[] {
  const points: PortPoint[] = [];
  for (const node of nodes) {
    const at = moved?.get(node.id) ?? node.position;
    for (const h of node.handles ?? [])
      points.push({
        key: portKey(node.id, h.type, h.id!),
        x: at.x + h.x! + h.width! / 2,
        y: at.y + h.y! + h.height! / 2,
      });
  }
  return points;
}

/**
 * The port nearest to `at` among those `accept`s, if its centre is within `within` of `at`. Ports
 * that are equally near are told apart by their order in the list. Used where a cable is dropped:
 * the browser answers with the nearest port of any kind, but a cable can only end on a port that
 * matches, and a matching port within reach is the one the person meant.
 */
export function nearestPort<P extends { x: number; y: number }>(
  ports: readonly P[],
  at: { x: number; y: number },
  within: number,
  accept: (port: P) => boolean = () => true,
): P | undefined {
  let best: P | undefined;
  let nearest = within;
  for (const port of ports) {
    const d = Math.hypot(port.x - at.x, port.y - at.y);
    if (d > nearest || !accept(port)) continue;
    // Strictly nearer, or the first one at the reach itself.
    if (best === undefined || d < nearest) {
      best = port;
      nearest = d;
    }
  }
  return best;
}

/** A point of a cell, relative to the centre of its port. */
export type Corner = [number, number];

/** Keeps the part of a convex polygon where `x * ux + y * uy <= limit`. */
function cut(polygon: Corner[], ux: number, uy: number, limit: number): Corner[] {
  const out: Corner[] = [];
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    const da = a[0] * ux + a[1] * uy - limit;
    const db = b[0] * ux + b[1] * uy - limit;
    if (da <= 0) out.push(a);
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * The cell of every port that has another port within twice `radius`: the square around its centre
 * cut at the line half way to each such port. Together with the round corners of the disc, the
 * cell is the part of the disc nearer to this port than to any other. Ports without a close
 * neighbour are not in the result. A cell that is empty (`[]`) belongs to a port that has another
 * at exactly its place: of those the first in the list keeps the place. Ports closer to each other
 * than `gap` are not cut apart (see `separation`).
 *
 * Two cells that only touch leave a hair of no answer between them: each polygon is written to a
 * hundredth of a pixel and placed by the browser on its own grid, so a point exactly on the line
 * half way may be in neither. Each cell therefore reaches `overlap` past the line, and in that
 * strip the browser gives the point to the one drawn last, which is `overlap` off at most.
 */
export function portPolygons(
  points: readonly PortPoint[],
  radius: number,
  gap = 0,
  overlap = 0,
): Map<string, Corner[]> {
  const cells = new Map<string, Corner[]>();
  const size = radius * 2;
  const sizeSquared = size * size;
  const gapSquared = Math.max(0, gap) ** 2;
  const grid = new Map<string, number[]>();
  const at = (i: number) => Math.floor(points[i]!.x / size) + "," + Math.floor(points[i]!.y / size);
  points.forEach((_, i) => {
    const key = at(i);
    const list = grid.get(key);
    if (list) list.push(i);
    else grid.set(key, [i]);
  });
  points.forEach((p, i) => {
    const gx = Math.floor(p.x / size);
    const gy = Math.floor(p.y / size);
    const near: { squared: number; dx: number; dy: number }[] = [];
    let keeps = true;
    for (let x = gx - 1; x <= gx + 1; x += 1)
      for (let y = gy - 1; y <= gy + 1; y += 1)
        for (const j of grid.get(x + "," + y) ?? []) {
          if (j === i) continue;
          const dx = points[j]!.x - p.x;
          const dy = points[j]!.y - p.y;
          const squared = dx * dx + dy * dy;
          if (squared >= sizeSquared) continue;
          if (squared < 1e-18) {
            if (j < i) keeps = false;
            continue;
          }
          if (squared < gapSquared) continue;
          near.push({ squared, dx, dy });
        }
    if (!keeps) return void cells.set(p.key, []);
    if (!near.length) return;
    // Compare squared distances for the many candidate neighbours. Only the few neighbours
    // whose bisectors can still cut the polygon need a square root.
    near.sort((a, b) => a.squared - b.squared);
    let polygon: Corner[] = [
      [-radius, -radius],
      [radius, -radius],
      [radius, radius],
      [-radius, radius],
    ];
    let widestSquared = 2 * radius * radius;
    for (const n of near) {
      // The line half way is farther than every corner: it cannot cut any more.
      if (n.squared / 4 >= widestSquared) break;
      const d = Math.sqrt(n.squared);
      polygon = cut(polygon, n.dx / d, n.dy / d, d / 2 + overlap);
      if (!polygon.length) break;
      widestSquared = 0;
      for (const [x, y] of polygon) widestSquared = Math.max(widestSquared, x * x + y * y);
    }
    cells.set(p.key, polygon);
  });
  return cells;
}

/**
 * `portPolygons` as CSS: the `clip-path` of the hit disc of each port that has a cell. The disc is
 * `2 * radius` wide, so a point of a cell, which is relative to the centre, is `radius` farther
 * from the corner that the clip path counts from. Plain pixels, not `calc(50% + ...)`: the browser
 * has nothing to resolve each time it paints.
 */
export function portCells(
  points: readonly PortPoint[],
  radius: number,
  gap = 0,
  overlap = 0,
): Map<string, string> {
  const css = new Map<string, string>();
  for (const [key, polygon] of portPolygons(points, radius, gap, overlap))
    css.set(
      key,
      polygon.length
        ? "polygon(" +
            polygon.map(([x, y]) => `${round(x + radius)}px ${round(y + radius)}px`).join(",") +
            ")"
        : "inset(50%)",
    );
  return css;
}

/** Ports written to per frame. Styling 2,000 hit discs in one go costs about 30 ms. */
const perFrame = 400;

/**
 * The elements of the ports on the page and the size and cell each one should have. Cards register
 * their ports when they mount (a card that scrolls into view later gets its values then); the
 * canvas replaces the size and the cells when positions or zoom have settled. The elements are
 * written a few hundred per frame, so that a view with thousands of ports never stalls a frame.
 * Nothing here renders again.
 */
export class PortHits {
  private elements = new Map<string, HTMLElement>();
  private cells = new Map<string, string>();
  private reach = "";
  private dirty = new Set<string>();
  private frame: number | undefined;
  private refs = new Map<string, (element: HTMLElement | null) => void>();

  /** A ref callback for the port with this key. The same key always gives the same function. */
  attach(key: string) {
    let ref = this.refs.get(key);
    if (!ref) {
      ref = (element) => {
        if (!element) {
          this.elements.delete(key);
          this.dirty.delete(key);
          return;
        }
        this.elements.set(key, element);
        this.write(key, element);
      };
      this.refs.set(key, ref);
    }
    return ref;
  }

  private write(key: string, element: HTMLElement) {
    this.dirty.delete(key);
    if (this.reach) element.style.setProperty("--bc-reach", this.reach);
    const cell = this.cells.get(key);
    if (cell) element.style.setProperty("--bc-cell", cell);
    else element.style.removeProperty("--bc-cell");
  }

  /** The diameter of the hit disc, in canvas pixels, of every port. */
  resize(diameter: number) {
    const reach = diameter + "px";
    if (reach === this.reach) return;
    this.reach = reach;
    for (const key of this.elements.keys()) this.dirty.add(key);
    this.schedule();
  }

  /** Makes `next` the cells of all ports. Only the ports that differ are written. */
  replace(next: Map<string, string>) {
    for (const key of this.cells.keys()) if (!next.has(key)) this.dirty.add(key);
    for (const [key, cell] of next) if (this.cells.get(key) !== cell) this.dirty.add(key);
    this.cells = next;
    this.schedule();
  }

  private schedule() {
    if (!this.dirty.size) return;
    // A few ports are written at once: a pointer that lands right after a zoom or a move must not
    // find the old sizes and cells. Only a view of hundreds of ports is spread over frames.
    if (this.dirty.size <= perFrame) return this.flush(perFrame);
    if (this.frame === undefined)
      this.frame = requestAnimationFrame(() => {
        this.frame = undefined;
        this.flush(perFrame);
      });
  }

  /** Writes up to `count` of the ports that are not up to date. */
  flush(count = Infinity) {
    for (const key of this.dirty) {
      if (count-- <= 0) break;
      const element = this.elements.get(key);
      if (element) this.write(key, element);
      else this.dirty.delete(key);
    }
    this.schedule();
  }

  /** Stops the writing that is queued. */
  dispose() {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
  }
}
