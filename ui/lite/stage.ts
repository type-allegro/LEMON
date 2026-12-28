// Puts every part of the map in its place (docs/desktop.md 11.6 and 17). React draws what a part
// says, and is not asked while the map moves: the stage writes places into the elements, and only
// those that changed. Looking around moves one element, so it costs no layout.
import { groundOf, type Camera } from "./camera.ts";
import { MOVE_MS, move } from "./map/move.ts";
import type { Box, Layout, Line } from "./map/shape.ts";
import { wire } from "./wire.ts";

/** The names under which the parts are put. */
export const PART = {
  block: (id: string) => `block ${id}`,
  heading: (feature: string) => `heading ${feature}`,
  reason: (step: string) => `reason ${step}`,
  goal: "goal",
} as const;

export interface Frame {
  world: HTMLElement;
  ground: HTMLElement;
  header: HTMLElement;
  ahead: SVGGElement;
  walked: SVGGElement;
}

interface Put {
  x: number;
  y: number;
  width: number;
  /** Null for a text: it is as high as it is, and as wide as it wants up to `width`. */
  height: number | null;
  shown: number;
  /** How far a block is filled. */
  share: number | null;
}
interface Drawn {
  path: SVGPathElement;
  d: string;
  shown: number;
  gone: boolean;
}
interface Way<T> {
  from: T;
  to: T;
  start: number;
}

/** So long after the last movement the browser draws the letters sharp again. */
const SHARP_AFTER_MS = 160;
/** `ease` in the words of CSS: exactly the same way. */
const EASE = "cubic-bezier(0.33333, 1, 0.66667, 1)";

const ease = (t: number): number => 1 - (1 - t) ** 3;
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const isSame = (a: Camera, b: Camera): boolean => a.x === b.x && a.y === b.y && a.scale === b.scale;

export class Stage {
  #frame: Frame | null = null;
  #elements = new Map<string, HTMLElement>();
  /** Where each part stands now, also one whose element is not there yet. */
  #puts = new Map<string, Put>();
  #written = new WeakMap<HTMLElement, Put>();
  #lines = new Map<string, Drawn>();

  #name = "";
  #map: Layout | null = null;
  #change: Way<Layout> | null = null;
  #camera: Camera = { x: 0, y: 0, scale: 1 };
  #travel: Way<Camera> | null = null;
  #header = 1;
  #grow: Way<number> | null = null;

  #request = 0;
  #sharp: ReturnType<typeof setTimeout> | undefined;
  /** The last change has ended: what went is gone. */
  onRest: () => void = () => {};

  /** The elements of the map itself. Returns how to let go of them. */
  open(frame: Frame): () => void {
    this.#frame = frame;
    return () => {
      cancelAnimationFrame(this.#request);
      clearTimeout(this.#sharp);
      this.#request = 0;
      for (const { path } of this.#lines.values()) path.remove();
      this.#lines.clear();
      this.#map = null;
      this.#change = this.#travel = this.#grow = null;
      this.#frame = null;
    };
  }

  /** An element that shows a part. */
  place = (name: string, element: HTMLElement): (() => void) => {
    this.#elements.set(name, element);
    const put = this.#puts.get(name);
    if (put) this.#write(element, put);
    return () => {
      // The part may have got another element before this one went.
      if (this.#elements.get(name) === element) this.#elements.delete(name);
    };
  };

  element = (name: string): HTMLElement | undefined => this.#elements.get(name);

  /** Where the person looks from at this moment, also in the middle of a movement. */
  get camera(): Camera {
    return this.#camera;
  }

  /**
   * Shows a map: from what is drawn now, so a change in the middle of another one goes on from there.
   * Another `name` is another map, which has nothing in common with the last one.
   */
  show(map: Layout, name: string, camera: Camera, header: number, still: boolean): void {
    const now = performance.now();
    const before = this.#map;
    const goal = this.#change?.to ?? before;
    if (!before || still) {
      this.#change = null;
      this.#draw(map);
      this.onRest();
    } else if (name !== this.#name) {
      this.#change = null;
      this.#draw(map);
      this.#come();
      this.onRest();
    } else if (goal !== map) {
      this.#change = { from: before, to: map, start: now };
      // A new part has its place before it is seen for the first time.
      this.#draw(move(before, map, 0));
    }
    this.#name = name;
    if (!before || still || header === this.#header) {
      this.#grow = null;
      this.#size(header);
    } else if (this.#grow?.to !== header) {
      this.#grow = { from: this.#header, to: header, start: now };
    }
    this.look(camera, !before || still);
    this.#go();
  }

  /** Looks from another place, at once or on the way there. */
  look(camera: Camera, still: boolean): void {
    if (still) {
      this.#travel = null;
      this.#see(camera);
    } else if (isSame(camera, this.#camera)) {
      this.#travel = null;
    } else if (!this.#travel || !isSame(this.#travel.to, camera)) {
      this.#travel = { from: this.#camera, to: camera, start: performance.now() };
      this.#go();
    }
  }

  #go(): void {
    if (this.#request === 0 && (this.#change || this.#travel || this.#grow))
      this.#request = requestAnimationFrame(this.#tick);
  }

  #tick = (now: number): void => {
    this.#request = 0;
    const part = ({ start }: Way<unknown>) => Math.min(1, Math.max(0, (now - start) / MOVE_MS));
    if (this.#travel) {
      const t = part(this.#travel);
      const { from, to } = this.#travel;
      if (t === 1) this.#travel = null;
      const e = ease(t);
      this.#see(
        t === 1
          ? to
          : {
              x: mix(from.x, to.x, e),
              y: mix(from.y, to.y, e),
              scale: mix(from.scale, to.scale, e),
            },
      );
    }
    if (this.#grow) {
      const t = part(this.#grow);
      const { from, to } = this.#grow;
      if (t === 1) this.#grow = null;
      this.#size(mix(from, to, ease(t)));
    }
    if (this.#change) {
      const t = part(this.#change);
      const { from, to } = this.#change;
      if (t === 1) this.#change = null;
      this.#draw(move(from, to, t));
      if (t === 1) this.onRest();
    }
    this.#go();
  };

  #see(camera: Camera): void {
    const { x, y, scale } = camera;
    this.#camera = camera;
    if (!this.#frame) return;
    const { world, ground } = this.#frame;
    const to = `translate(${x}px, ${y}px) scale(${scale})`;
    if (world.style.transform === to) return;
    // A layer of its own while it moves. Afterwards the letters are drawn for the size they have.
    if (world.style.transform !== "") {
      world.style.willChange = ground.style.willChange = "transform";
      clearTimeout(this.#sharp);
      this.#sharp = setTimeout(() => {
        world.style.willChange = ground.style.willChange = "";
      }, SHARP_AFTER_MS);
    }
    world.style.transform = to;
    const own = groundOf(camera);
    ground.style.transform = `translate(${own.x}px, ${own.y}px) scale(${own.scale})`;
  }

  /**
   * Another map comes in as one. Nothing of it moves, and 200 blocks that come in each for itself cost
   * more than a picture has time for (chapter 17). The goal is in both.
   */
  #come(): void {
    const goal = this.#elements.get(PART.goal);
    for (const part of this.#frame?.world.children ?? [])
      if (part !== goal) part.animate({ opacity: [0, 1] }, { duration: MOVE_MS, easing: EASE });
  }

  #size(header: number): void {
    this.#header = header;
    if (this.#frame) this.#frame.header.style.transform = header === 1 ? "" : `scale(${header})`;
  }

  #draw(map: Layout): void {
    this.#map = map;
    const puts = new Map<string, Put>();
    const text = (box: Box & { shown: number }): Put => ({ ...box, height: null, share: null });
    for (const block of map.blocks) puts.set(PART.block(block.id), block);
    for (const heading of map.headings) puts.set(PART.heading(heading.feature), text(heading));
    for (const reason of map.reasons) puts.set(PART.reason(reason.step), text(reason));
    if (map.goal) puts.set(PART.goal, { ...map.goal, shown: 1, share: null });
    this.#puts = puts;
    for (const [name, put] of puts) {
      const element = this.#elements.get(name);
      if (element) this.#write(element, put);
    }
    this.#wire(map.lines);
  }

  #write(element: HTMLElement, put: Put): void {
    const last = this.#written.get(element);
    const { style } = element;
    if (last?.x !== put.x || last.y !== put.y)
      style.transform = `translate(${put.x}px, ${put.y}px)`;
    if (last?.width !== put.width)
      style[put.height === null ? "maxWidth" : "width"] = `${put.width}px`;
    if (put.height !== null && last?.height !== put.height) style.height = `${put.height}px`;
    if (last?.shown !== put.shown) style.opacity = put.shown === 1 ? "" : String(put.shown);
    if (put.share !== null && last?.share !== put.share)
      style.setProperty("--share", `${put.share * 100}%`);
    this.#written.set(element, put);
  }

  #wire(lines: readonly Line[]): void {
    const frame = this.#frame;
    if (!frame) return;
    const left = new Set(this.#lines.keys());
    for (const { from, to, points, gone, shown } of lines) {
      const name = JSON.stringify([from, to]);
      left.delete(name);
      let line = this.#lines.get(name);
      if (!line) {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        line = { path, d: "", shown: 1, gone };
        this.#lines.set(name, line);
        (gone ? frame.walked : frame.ahead).append(path);
      }
      const d = wire(points);
      if (line.d !== d) line.path.setAttribute("d", d);
      if (line.shown !== shown) line.path.style.opacity = shown === 1 ? "" : String(shown);
      if (line.gone !== gone) (gone ? frame.walked : frame.ahead).append(line.path);
      Object.assign(line, { d, shown, gone });
    }
    for (const name of left) {
      this.#lines.get(name)?.path.remove();
      this.#lines.delete(name);
    }
  }
}
