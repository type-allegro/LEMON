// Where the person looks at the map from (docs/desktop.md section 12.3). It moves the map with
// transforms only, outside of React. Drawn anew is a level when the zoom turns to it, and the part of
// it when the canvas leaves what is drawn (section 17).
import { create } from "zustand";
import { groundOf } from "../../lite/camera.ts";
import type { Place } from "../../state/view.ts";
import type { Point, Rect, Size } from "./calc/types.ts";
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
  moveBy,
  nextZoom,
  OWN,
  partOf,
  placeAt,
  rectOf,
  scaleOf,
  shiftOf,
  show,
  turnTo,
  zoomAt,
  type Level,
  type Levels,
  type View,
} from "./calc/view.ts";

/** What of the view has to be drawn. The place itself is not in it. */
export interface Drawn {
  level: Level;
  /**
   * The level Names of a project that fits on the canvas at its own size: its files are drawn, with
   * nothing but their names.
   */
  isPlain: boolean;
  /** The zoom as the tools say it, in percent. */
  percent: number;
  part: Rect;
}
/** Null while no map is on screen. */
export const useEye = create<Drawn | null>(() => null);

export interface Scene {
  /** What is shown: another project begins with a view of its own. */
  name: string;
  room: Size;
  /** The places are not the last ones yet: the code, or the lines on its sheets, are being read. */
  isOpen: (level: Level) => boolean;
  layoutOf: <L extends Level>(level: L) => Levels[L];
}

interface Stage {
  world: HTMLElement;
  ground: HTMLElement;
  /** The map stands still again: where it was left, to come back to. */
  keep: (place: Place) => void;
}

const GLIDE_MS = 180;
/** After the last movement the letters are drawn anew for the size they have. */
const SHARP_AFTER_MS = 160;
const ease = (t: number) => 1 - (1 - t) ** 3;

const isStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

class Eye {
  #scene: Scene | null = null;
  #stage: Stage | null = null;
  #view: View | null = null;
  /** The person moved the map: from then on only they do. */
  #own = false;
  /** The person chose the names, and the files are drawn for them (`Drawn.isPlain`). */
  #isPlain = false;
  /** The level the person chose, and around which file, until they move the map. */
  #chosen: { level: Level; marked: string | null } | null = null;
  /** What the keys are at. */
  #entry: string | null = null;
  /** The level that is on the page. The view is ahead of it until the new one is drawn. */
  #level: Level | null = null;
  #frame = 0;
  #sharp: ReturnType<typeof setTimeout> | undefined;
  /** The file that was marked last in each project: only another one is brought onto the canvas. */
  #marked = new Map<string, string | null>();

  open(stage: Stage): () => void {
    this.#stage = stage;
    return () => {
      cancelAnimationFrame(this.#frame);
      clearTimeout(this.#sharp);
      this.#keep();
      this.#stage = this.#scene = this.#view = this.#level = null;
      this.#isPlain = false;
      useEye.setState(null, true);
    };
  }

  /** What there is to look at now. `place` is where this project was left. */
  settle(scene: Scene, place: Place | undefined): void {
    const before = this.#scene;
    this.#scene = scene;
    if (!this.#view || before?.name !== scene.name) {
      this.#own = place?.zoom !== undefined;
      this.#chosen = null;
      this.#isPlain = false;
      const level = levelAt(place?.zoom ?? 1, null);
      return this.#look(
        place?.zoom === undefined
          ? this.#whole()
          : { level, zoom: place.zoom, x: place.x, y: place.y },
      );
    }
    const view = this.#view;
    const isResized = before.room.w !== scene.room.w || before.room.h !== scene.room.h;
    const isMoved = before.layoutOf !== scene.layoutOf;
    const wasOpen = isMoved && before.isOpen(view.level);
    if (!this.#own) return this.#look(isResized || wasOpen ? this.#whole() : view);
    if (!isMoved) return this.#look(view);
    if (!wasOpen) return this.#look(this.#stay(view, before));
    this.#look(this.#chosen ? this.#around(this.#chosen.level, this.#chosen.marked) : view);
  }

  /** What is on the canvas stays there when the places of the level change. */
  #stay(view: View, before: Scene): View {
    const { level } = view;
    const [was, is] = [before.layoutOf(level), this.#scene!.layoutOf(level)];
    if (was === is) return view;
    const by = shiftOf(level, was, is, partOf(view, before.room, 0));
    return moveBy(view, -by.x * scaleOf(view), -by.y * scaleOf(view));
  }

  /** A level is on the page now. */
  drawn(level: Level): void {
    this.#level = level;
    this.#place();
  }

  /** Without a zoom, the whole of the project is shown again. */
  #keep(): void {
    if (!this.#view || !this.#scene) return;
    const { x, y, zoom } = atRest(this.#view, this.#scene.room);
    this.#stage?.keep(this.#own ? { x, y, zoom } : { x: 0, y: 0 });
  }

  // ---- what the person does -----------------------------------------------------------------

  pan(dx: number, dy: number): void {
    if (this.#view) this.#go(moveBy(this.#view, dx, dy), true);
  }

  /** Zooms at a point of the canvas; the level follows. */
  zoom(by: number, at: Point): void {
    if (this.#view) this.#zoomTo(this.#view.zoom * by, at, true);
  }

  /** Tells what the keys are at. A step nearer keeps it in sight (section 15.4); null while no key was used. */
  hold(entry: string | null): void {
    this.#entry = entry;
  }

  /** One step nearer or farther, around the middle. */
  step(by: 1 | -1): void {
    if (!this.#view) return;
    const at = this.#middle();
    const next = this.#zoomed(nextZoom(this.#view.zoom, by), at);
    const { layoutOf, room } = this.#scene!;
    const rect = this.#entry && rectOf(next.level, layoutOf(next.level), this.#entry);
    this.#go(rect && !isSeen(next, rect, room) ? show(next, rect, room) : next, false);
  }

  /** The size the level Files is drawn at in its own, around the middle. */
  toOwn(): void {
    if (this.#view) this.#zoomTo(1, this.#middle(), false);
  }

  /** A level at its own size, around the marked file or what is in the middle. */
  choose(chosen: Level, marked: string | null): void {
    if (!this.#view) return;
    this.#isPlain = chosen === "names" && this.#hasRoom();
    const level = this.#isPlain ? "files" : chosen;
    this.#go(this.#around(level, marked), false);
    this.#chosen = { level, marked };
  }

  /** Whether every file is on the level Files by its name, and all of it fits at its own size. */
  #hasRoom(): boolean {
    const { layoutOf, room } = this.#scene!;
    const { boxes, bounds } = layoutOf("files");
    const isWhole = boxes.every(
      ({ kind, rows }) => kind !== "cluster" && rows.every((row) => row.kind !== "rest"),
    );
    return isWhole && fit("files", bounds, room).zoom === OWN.files;
  }

  #around(level: Level, marked: string | null): View {
    const [view, { layoutOf, room }] = [this.#view!, this.#scene!];
    const to = layoutOf(level);
    const all = fit(level, to.bounds, room);
    if (all.zoom === OWN[level]) return all;
    const at = this.#middle();
    const path = marked ?? fileAt(view.level, layoutOf(view.level), placeAt(view, at));
    const rect = path === null ? null : rectOf(level, to, path);
    const own = zoomAt({ ...view, level }, at, OWN[level]);
    return level === "code"
      ? fromTop(own, rect, to.bounds, room)
      : around(own, rect ?? to.bounds, to.bounds, room);
  }

  fit(): void {
    if (!this.#view) return;
    const { level } = this.#view;
    const scene = this.#scene!;
    const all = fit(level, scene.layoutOf(level).bounds, scene.room);
    this.#go(levelAt(all.zoom, level) === level ? all : this.#whole(), false);
    this.#own = false;
  }

  /** The person marked this file on the map itself: nothing has to be brought to them. */
  found(path: string): void {
    if (this.#scene) this.#marked.set(this.#scene.name, path);
  }

  /** Brings a file that was marked now onto the canvas when it is not there. */
  mark(path: string | null): void {
    const name = this.#scene?.name;
    if (name === undefined || this.#marked.get(name) === path) return;
    this.#marked.set(name, path);
    const rect = path === null ? null : this.#rect(path);
    if (rect) this.seePlace(rect);
  }

  seePlace(rect: Rect): void {
    const [view, scene] = [this.#view, this.#scene];
    if (view && scene && !isSeen(view, rect, scene.room))
      this.#go(show(view, rect, scene.room), false);
  }

  /** Brings a file to the middle, on the level of the files when this one does not have it. */
  centre(path: string): void {
    const [view, scene] = [this.#view, this.#scene];
    if (!view || !scene) return;
    const rect = this.#rect(path);
    if (rect) return this.#go(centre(view, rect, scene.room), false);
    if (rectOf("files", scene.layoutOf("files"), path)) this.choose("files", path);
  }

  /** Where a place of the level is on the canvas. */
  onCanvas(rect: Rect): Rect | null {
    const view = this.#view;
    if (!view) return null;
    const scale = scaleOf(view);
    return {
      x: view.x + rect.x * scale,
      y: view.y + rect.y * scale,
      w: rect.w * scale,
      h: rect.h * scale,
    };
  }

  // ---- how it moves -------------------------------------------------------------------------

  #middle(): Point {
    const { w, h } = this.#scene!.room;
    return { x: w / 2, y: h / 2 };
  }

  #rect(path: string): Rect | null {
    const [view, scene] = [this.#view, this.#scene];
    return view && scene && rectOf(view.level, scene.layoutOf(view.level), path);
  }

  /** The whole project: its files, or the names of a project whose files would be too small. */
  #whole(): View {
    const { layoutOf, room } = this.#scene!;
    const files = fit("files", layoutOf("files").bounds, room);
    if (levelAt(files.zoom, null) === "files") return files;
    return fit("names", layoutOf("names").bounds, room);
  }

  #turned(view: View, level: Level, at: Point): View {
    if (level === view.level) return view;
    const { layoutOf, room } = this.#scene!;
    return turnTo(view, layoutOf(view.level), level, layoutOf(level), at, room);
  }

  #zoomed(zoom: number, at: Point): View {
    const next = zoomAt(this.#view!, at, zoom);
    return this.#turned(next, levelAt(next.zoom, next.level), at);
  }

  #zoomTo(zoom: number, at: Point, byHand: boolean): void {
    this.#go(this.#zoomed(zoom, at), byHand);
  }

  /** `byHand`: the movement of the hand itself, which needs no way of its own. */
  #go(to: View, byHand: boolean): void {
    this.#own = true;
    this.#chosen = null;
    cancelAnimationFrame(this.#frame);
    const from = this.#view!;
    if (byHand || from.level !== to.level || isStill()) return this.#look(to);
    const end = this.#held(to);
    const began = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - began) / GLIDE_MS));
      const mix = (a: number, b: number) => a + (b - a) * ease(t);
      this.#look(
        t === 1
          ? end
          : {
              level: end.level,
              zoom: mix(from.zoom, end.zoom),
              x: mix(from.x, end.x),
              y: mix(from.y, end.y),
            },
      );
      if (t < 1) this.#frame = requestAnimationFrame(tick);
    };
    this.#frame = requestAnimationFrame(tick);
  }

  #held(view: View): View {
    const { layoutOf, room } = this.#scene!;
    return held(view, layoutOf(view.level).bounds, room);
  }

  #look(to: View): void {
    const { room } = this.#scene!;
    const view = this.#held(to);
    this.#view = view;
    if (view.level !== "files") this.#isPlain = false;
    const isPlain = this.#isPlain;
    if (this.#level === view.level) this.#place();
    const last = useEye.getState();
    const part = drawnPart(view, room, last?.level === view.level ? last.part : null);
    const percent = Math.round(view.zoom * 100);
    if (
      last?.level !== view.level ||
      last.part !== part ||
      last.percent !== percent ||
      last.isPlain !== isPlain
    )
      useEye.setState({ level: view.level, isPlain, percent, part }, true);
  }

  #place(): void {
    if (!this.#stage || !this.#view) return;
    const { world, ground } = this.#stage;
    const { x, y } = this.#view;
    const scale = scaleOf(this.#view);
    const to = `translate(${x}px, ${y}px) scale(${scale})`;
    if (world.style.transform === to) return;
    if (world.style.transform !== "") {
      world.style.willChange = ground.style.willChange = "transform";
      clearTimeout(this.#sharp);
      this.#sharp = setTimeout(() => {
        world.style.willChange = ground.style.willChange = "";
        this.#keep();
      }, SHARP_AFTER_MS);
    }
    world.style.transform = to;
    const own = groundOf({ x, y, scale });
    ground.style.transform = `translate(${own.x}px, ${own.y}px) scale(${own.scale})`;
  }
}

/** There is one map on screen: its tools and its canvas speak of the same view. */
export const eye = new Eye();
