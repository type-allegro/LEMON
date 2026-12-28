// Where the person looks, over all changes of the map (docs/desktop.md 11.4 and 11.6). A map nobody
// moved stands as a whole and follows the work. One the person moved stays, and follows only after
// their hands were off it for 30 seconds.
import {
  across,
  atRest,
  kept,
  onto,
  toSee,
  whole,
  zoomAt,
  zoomed,
  type Camera,
  type Room,
} from "./camera.ts";
import type { Depth } from "./map/far.ts";
import { HANDS_OFF_MS } from "./map/move.ts";
import type { Layout, Point } from "./map/shape.ts";

export interface Scene {
  /** What the map is of. Another one begins anew. */
  of: string;
  map: Layout;
  /** Both maps of a plan; null for the way of a conversation without one. */
  sight: { standing: Depth; near: Layout; far: Layout } | null;
  /** The scale of the header: that of the map as a whole. */
  header: number;
  room: Room;
  /** The feature of each step. */
  home: ReadonlyMap<string, string>;
  /** The block to keep in view. */
  work: string | null;
}

/** What draws it (`Stage`). */
export interface Screen {
  readonly camera: Camera;
  show: (map: Layout, name: string, camera: Camera, header: number, still: boolean) => void;
  look: (camera: Camera, still: boolean) => void;
}

export class Looking {
  #screen: Screen;
  #scene: Scene | null = null;
  #camera: Camera | null = null;
  /** `rest`: nobody moved it. `whole`: all of it was asked for. `own`: the person moved it. */
  #mode: "rest" | "whole" | "own" = "rest";
  /** The camera for the map that comes next, when the person goes from near to far or back. */
  #next: Camera | null = null;
  #hands = -Infinity;
  #timer: ReturnType<typeof setTimeout> | undefined;

  /** The person went to the other map; null for the one that is shown by itself. */
  onDepth: (depth: Depth | null) => void = () => {};
  /** The map was moved, or stands as it does by itself. */
  onMoved: (moved: boolean) => void = () => {};

  constructor(screen: Screen) {
    this.#screen = screen;
  }

  /** Goes on where the person left the map before. They find it there, and it follows only later. */
  begin(camera: Camera): void {
    this.#next = camera;
    this.#mode = "own";
    this.#hands = Date.now();
  }

  /** The camera of a map the person moved, to go on there later. */
  get own(): { camera: Camera; kind: Layout["kind"] } | null {
    if (this.#mode !== "own" || !this.#camera || !this.#scene) return null;
    return { camera: this.#camera, kind: this.#scene.map.kind };
  }

  end(): void {
    clearTimeout(this.#timer);
  }

  /** The map changed, its window, or the work. `still` leaves out the way there. */
  settle(scene: Scene, still: boolean): void {
    const before = this.#scene;
    const same = before?.of === scene.of;
    if (before && !same) {
      this.#mode = "rest";
      this.#next = null;
    }
    const last = same && before.map.kind === scene.map.kind ? this.#camera : null;
    this.#scene = scene;
    const { map, room, header } = scene;
    // A map that fits stands as it does by itself: then it makes room for an opened block.
    if (this.#mode === "whole" && map.fit >= map.scale) this.#mode = "rest";
    let camera: Camera;
    if (this.#next) camera = kept(this.#next, map, room);
    else if (this.#mode === "whole") camera = whole(map, room, header);
    else if (this.#mode === "own" && last) camera = kept(last, map, room);
    else camera = atRest(map, last, room);
    this.#next = null;
    this.#camera = this.#followed(camera);
    this.#screen.show(map, `${scene.of} ${map.kind}`, this.#camera, header, still);
    this.#say();
  }

  /**
   * Zooms by a factor. What is at `at` stays there; without it the middle does. A `block` that has
   * the focus stays in view.
   */
  zoom(by: number, at: Point | null, still: boolean, block: string | null = null): void {
    const scene = this.#scene;
    if (!scene) return;
    const { map, sight, room, header, home } = scene;
    const point = at ?? { x: room.width / 2, y: room.height / 2 };
    const camera = this.#grab(still);
    const next = zoomed(camera, map.kind, by, map, sight?.far ?? null);
    if (sight && next.kind !== map.kind) {
      const other = next.kind === "far" ? sight.far : sight.near;
      this.#next = across(map, other, camera, point, next.scale, home);
      this.onDepth(next.kind as Depth);
    } else {
      const to = zoomAt(camera, point, next.scale);
      this.#go(block === null ? to : toSee(map, kept(to, map, room), room, header, block), still);
    }
  }

  /** Moves the map by so many pixels of the window. */
  pan(dx: number, dy: number, still: boolean): void {
    if (!this.#scene) return;
    const camera = this.#grab(still);
    this.#go({ ...camera, x: camera.x + dx, y: camera.y + dy }, still);
  }

  /** Shows all of it, and follows the work again. */
  fit(still: boolean): void {
    const scene = this.#scene;
    if (!scene) return;
    this.#mode = "whole";
    this.#hands = -Infinity;
    if (scene.sight && scene.map.kind !== scene.sight.standing) return this.onDepth(null);
    this.#camera = null;
    this.settle(scene, still);
  }

  /** Goes from a feature to its steps. */
  into(feature: string): void {
    const scene = this.#scene;
    if (!scene?.sight) return;
    const { sight, room, header, home } = scene;
    const camera = onto(sight.near, feature, room, header, home);
    if (!camera) return;
    this.#grab(false);
    this.#next = camera;
    this.onDepth("near");
  }

  /** The person went to a block with the keyboard, or opened it: it has to be seen. */
  see(block: string, still: boolean): void {
    const scene = this.#scene;
    if (!scene || !this.#camera) return;
    const camera = toSee(scene.map, this.#camera, scene.room, scene.header, block);
    if (camera === this.#camera) return;
    this.#grab(false);
    this.#camera = camera;
    this.#screen.look(camera, still);
    this.#say();
  }

  /** The person has the map in the hands from here on. */
  #grab(still: boolean): Camera {
    this.#hands = Date.now();
    this.#mode = "own";
    this.#wait(HANDS_OFF_MS);
    // A hand takes the map where it is drawn now. A key goes on from where the last one goes to.
    return still || !this.#camera ? this.#screen.camera : this.#camera;
  }

  #go(camera: Camera, still: boolean): void {
    const { map, room } = this.#scene!;
    this.#camera = kept(camera, map, room);
    this.#screen.look(this.#camera, still);
    this.#say();
  }

  #followed(camera: Camera): Camera {
    const { map, room, header, work } = this.#scene!;
    if (work === null || this.#mode === "whole") return camera;
    const rest = this.#hands + HANDS_OFF_MS - Date.now();
    if (rest > 0) {
      this.#wait(rest);
      return camera;
    }
    return toSee(map, camera, room, header, work);
  }

  #wait(ms: number): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      if (!this.#camera) return;
      const camera = this.#followed(this.#camera);
      if (camera === this.#camera) return;
      this.#camera = camera;
      this.#screen.look(camera, false);
      this.#say();
    }, ms);
  }

  #say(): void {
    const { map } = this.#scene!;
    const { x, y, scale } = this.#camera!;
    this.onMoved(x !== 0 || y !== 0 || scale !== map.scale);
  }
}
