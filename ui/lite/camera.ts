// Where the person looks at the map from (docs/desktop.md 11.4 and 11.6). A camera says where the
// corner of the map stands in the window and how large it is drawn: `window = map × scale + corner`.
import {
  HEADER,
  LEAST_SCALE,
  TRUNK_TOP,
  TRUNK_X,
  clamp,
  type Box,
  type Layout,
  type Point,
} from "./map/shape.ts";
import { depth, type Depth } from "./map/far.ts";
import { follow } from "./map/move.ts";

export interface Camera extends Point {
  scale: number;
}
/** The part of the window the map has beside the request panel. */
export interface Room {
  width: number;
  height: number;
}

export const MOST_SCALE = 2;
/** So much of the map stays in the window, however far it is dragged. */
const KEPT = 80;
/** Beside and below a map that is shown whole. */
const REST = 20;
/** Around the steps of a feature that was chosen from afar. */
const AROUND = 40;
/** A feature chosen from afar is shown in steps, so not smaller than where they begin. */
const STEPS_SCALE = 0.8;
/** The lower edge of the header, which covers the map once it was moved. */
const TOP = HEADER.y + HEADER.height;

/** Another scale; what is at `at` in the window stays there. */
export function zoomAt(camera: Camera, at: Point, scale: number): Camera {
  const by = scale / camera.scale;
  return { scale, x: at.x - (at.x - camera.x) * by, y: at.y - (at.y - camera.y) * by };
}

/** The camera, moved so that some of the map is in the window. */
export function kept(camera: Camera, map: Layout, room: Room): Camera {
  const { scale } = camera;
  const x = clamp(camera.x, KEPT - map.width * scale, Math.max(0, room.width - KEPT));
  const y = clamp(camera.y, KEPT - map.height * scale, Math.max(0, room.height - KEPT));
  return x === camera.x && y === camera.y ? camera : { scale, x, y };
}

/**
 * The camera of a map nobody moved. A map that fits stands at its corner. One that does not stays
 * where the work has led it, as far as there is still something to see.
 */
export function atRest(map: Layout, was: Camera | null, room: Room): Camera {
  const { scale } = map;
  if (!was || map.fit >= scale) return { scale, x: 0, y: 0 };
  const least = (size: number, seen: number): number => Math.min(0, seen - size * scale - AROUND);
  return {
    scale,
    x: clamp((was.x * scale) / was.scale, least(map.width, room.width), 0),
    y: clamp((was.y * scale) / was.scale, least(map.height, room.height), 0),
  };
}

/**
 * All of it (`Fit`), also when that is smaller than a map is drawn by itself. The header keeps its
 * size then: the map begins below it, with the trunk at its bar.
 */
export function whole(map: Layout, room: Room, header: number): Camera {
  if (map.fit >= map.scale) return { scale: map.scale, x: 0, y: 0 };
  const left = TRUNK_X * header;
  const top = TRUNK_TOP * header;
  const scale = Math.min(
    header,
    Math.max(1, room.width - left - REST) / Math.max(1, map.width - TRUNK_X),
    Math.max(1, room.height - top - REST) / Math.max(1, map.height - TRUNK_TOP),
  );
  return { scale, x: left - TRUNK_X * scale, y: top - TRUNK_TOP * scale };
}

/** The camera from which a block is seen, below the header: the same one when it is seen already. */
export function toSee(
  map: Layout,
  camera: Camera,
  room: Room,
  header: number,
  block: string,
): Camera {
  const { scale } = camera;
  const top = TOP * header;
  const seen: Box = {
    x: -camera.x / scale,
    y: (top - camera.y) / scale,
    width: room.width / scale,
    height: Math.max(1, room.height - top) / scale,
  };
  const next = follow(map, seen, block);
  return next === seen ? camera : { scale, x: -next.x * scale, y: top - next.y * scale };
}

// ---- near and far ---------------------------------------------------------------------------

/**
 * One number for both maps: the scale of the steps. Where the steps end (75%) the features begin at
 * the size in which all of them are seen, so a turn of the wheel goes on where the last one ended.
 */
export const zoomOf = (scale: number, kind: Layout["kind"], far: Layout | null): number =>
  kind === "far" && far ? (scale / far.scale) * LEAST_SCALE : scale;
export const scaleOf = (zoom: number, kind: Layout["kind"], far: Layout | null): number =>
  kind === "far" && far ? (zoom / LEAST_SCALE) * far.scale : zoom;

/** What the person zooms to: the scale, and whether steps or features are seen there. */
export function zoomed(
  camera: Camera,
  kind: Layout["kind"],
  by: number,
  map: Layout,
  far: Layout | null,
): { scale: number; kind: Layout["kind"] } {
  const smallest = far ? zoomOf(far.fit, "far", far) : map.fit;
  const zoom = clamp(zoomOf(camera.scale, kind, far) * by, smallest / 2, MOST_SCALE);
  const next = kind === "free" ? kind : depth(zoom, kind as Depth);
  return { kind: next, scale: scaleOf(zoom, next, far) };
}

const around = (boxes: readonly Box[]): Box => {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map((box) => box.x + box.width)) - x,
    height: Math.max(...boxes.map((box) => box.y + box.height)) - y,
  };
};
const away = (box: Box, { x, y }: Point): number =>
  Math.hypot(x - clamp(x, box.x, box.x + box.width), y - clamp(y, box.y, box.y + box.height));

/** The place a feature takes on a map: its block, or those of its steps. Null when it has none. */
function placeOf(map: Layout, feature: string, home: ReadonlyMap<string, string>): Box | null {
  const boxes: Box[] = map.blocks.filter((block) =>
    map.kind === "far" ? block.id === feature : home.get(block.id) === feature,
  );
  if (boxes.length === 0) return null;
  return around([...boxes, ...map.headings.filter((heading) => heading.feature === feature)]);
}

/** The camera on the other map at which the feature under the pointer stays there. */
export function across(
  from: Layout,
  to: Layout,
  camera: Camera,
  at: Point,
  scale: number,
  home: ReadonlyMap<string, string>,
): Camera {
  const point = { x: (at.x - camera.x) / camera.scale, y: (at.y - camera.y) / camera.scale };
  const near = from.blocks.reduce<Layout["blocks"][number] | null>(
    (best, block) => (best && away(best, point) <= away(block, point) ? best : block),
    null,
  );
  const feature = near && (from.kind === "far" ? near.id : home.get(near.id));
  const [here, there] = feature
    ? [placeOf(from, feature, home), placeOf(to, feature, home)]
    : [null, null];
  if (!here || !there) return { scale, x: 0, y: 0 };
  const part = (value: number, start: number, size: number): number =>
    clamp((value - start) / size, 0, 1);
  const x = there.x + part(point.x, here.x, here.width) * there.width;
  const y = there.y + part(point.y, here.y, here.height) * there.height;
  return { scale, x: at.x - x * scale, y: at.y - y * scale };
}

/** The camera that shows the steps of a feature: all of them, or their beginning. */
export function onto(
  map: Layout,
  feature: string,
  room: Room,
  header: number,
  home: ReadonlyMap<string, string>,
): Camera | null {
  const place = placeOf(map, feature, home);
  if (!place) return null;
  const top = TOP * header;
  const height = room.height - top;
  const scale = clamp(
    Math.min((room.width - 2 * AROUND) / place.width, (height - 2 * AROUND) / place.height),
    STEPS_SCALE,
    1,
  );
  const start = (size: number, seen: number): number => Math.max(AROUND, (seen - size) / 2);
  return {
    scale,
    x: start(place.width * scale, room.width) - place.x * scale,
    y: top + start(place.height * scale, height) - place.y * scale,
  };
}

// ---- the ground -----------------------------------------------------------------------------

/** The side of a square of the ground at 100%. */
const CELL = 20;

/** The ground goes with the map, and its squares stay between 15 and 30 pixels. */
export function groundOf({ x, y, scale }: Camera): Camera {
  let own = scale;
  while (own < 0.75) own *= 2;
  while (own >= 1.5) own /= 2;
  const cell = CELL * own;
  const into = (value: number): number => (((value % cell) + cell) % cell) - cell;
  return { scale: own, x: x === 0 ? 0 : into(x), y: y === 0 ? 0 : into(y) };
}
