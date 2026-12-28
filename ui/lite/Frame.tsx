// The frame of the map: its ground, its lines, the header and what the hands and the keys do on it
// (docs/desktop.md 11.4, 11.6 and 15.4). It draws no part itself: it gets them, and keeps those that
// went until they have faded.
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import type { Place } from "../state/view.ts";
import { usePlace } from "../state/view.ts";
import { useCommand } from "../state/keys.ts";
import { IconButton } from "../base/Button.tsx";
import { t } from "../l10n/index.ts";
import { MapContext, type MapActs } from "./context.ts";
import { watchHands } from "./hands.ts";
import type { Looking, Scene } from "./looking.ts";
import type { Layout } from "./map/shape.ts";
import { reach } from "./reach.ts";
import { PART, type Stage } from "./stage.ts";
import "./Frame.css";

/** A press of an arrow key moves the map so far, and a sign key zooms by so much. */
const STEP = 80;
const NEARER = 1.25;
const WAYS: Record<string, readonly [x: number, y: number]> = {
  ArrowLeft: [1, 0],
  ArrowRight: [-1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
};

export type Parts = ReadonlyMap<string, ReactElement>;

export interface FrameProps {
  stage: Stage;
  looking: Looking;
  acts: MapActs;
  scene: Scene;
  /** The size of the window: a change of it is followed at once, without a movement. */
  size: { width: number; height: number };
  /** Every part of the map by its name, and all of them as a list. */
  parts: Parts;
  children: ReactNode;
  header: (over: boolean) => ReactElement<{ ref?: React.Ref<HTMLElement> }>;
  foot: ReactNode;
  opened: string | null;
  onClose: () => void;
  /** The block that gets the focus with the next map. */
  goal: React.RefObject<string | null>;
}

const isStill = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** What was on the map before and is not any more. It goes when the movement has ended. */
function useLeaving(name: string, parts: Parts): [leaving: Parts, clear: () => void] {
  const [seen, setSeen] = useState({ name, parts, leaving: new Map() as Parts });
  if (seen.parts !== parts || seen.name !== name) {
    const before = seen.name === name ? [...seen.leaving, ...seen.parts] : [];
    setSeen({ name, parts, leaving: new Map(before.filter(([id]) => !parts.has(id))) });
  }
  const clear = useCallback(
    () => setSeen((now) => (now.leaving.size === 0 ? now : { ...now, leaving: new Map() })),
    [],
  );
  return [seen.leaving, clear];
}

export function Frame(props: FrameProps) {
  const { stage, looking, acts, scene, size, parts, opened, onClose, goal } = props;
  const map = useRef<HTMLElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const ground = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const ahead = useRef<SVGGElement>(null);
  const walked = useRef<SVGGElement>(null);
  const [over, setOver] = useState(false);
  const [leaving, clear] = useLeaving(`${scene.of} ${scene.map.kind}`, parts);
  /** The block Tab goes to. */
  const current = useRef<string | null>(null);
  const [, keepNear] = usePlace(placeOf(scene.of, "near"));
  const [, keepFar] = usePlace(placeOf(scene.of, "far"));
  const keep = useRef<(own: Looking["own"]) => void>(() => {});
  useLayoutEffect(() => {
    keep.current = (own) => {
      const to = (is: boolean): Place =>
        own && is ? { x: own.camera.x, y: own.camera.y, zoom: own.camera.scale } : { x: 0, y: 0 };
      keepNear(to(own?.kind !== "far"));
      keepFar(to(own?.kind === "far"));
    };
  });

  useLayoutEffect(() => {
    const element = map.current!;
    const close = stage.open({
      world: world.current!,
      ground: ground.current!,
      header: header.current!,
      ahead: ahead.current!,
      walked: walked.current!,
    });
    const stop = watchHands(element, {
      pan: (dx, dy) => looking.pan(dx, dy, true),
      zoom: (by, at) => looking.zoom(by, at, true),
    });
    return () => {
      keep.current(looking.own);
      looking.end();
      stop();
      close();
    };
  }, [stage, looking]);

  const faceOf = useCallback(
    (id: string | null) =>
      id === null ? null : stage.element(PART.block(id))?.querySelector<HTMLElement>("button"),
    [stage],
  );
  /** Tab reaches the map once: at the block that had the focus last. */
  const reachable = useCallback(
    (id: string | null) => {
      const [before, face] = [faceOf(current.current), faceOf(id)];
      if (before && before !== face) before.tabIndex = -1;
      if (face) face.tabIndex = 0;
      current.current = id;
    },
    [faceOf],
  );

  const last = useRef<typeof size | null>(null);
  useLayoutEffect(() => {
    stage.onRest = clear;
    looking.onMoved = setOver;
    const before = last.current;
    const isResized = before?.width !== size.width || before.height !== size.height;
    last.current = size;
    looking.settle(scene, isResized || isStill());
    const { blocks } = scene.map;
    const has = (id: string | null) => blocks.some((block) => block.id === id);
    const first = has(scene.work) ? scene.work : (blocks[0]?.id ?? null);
    reachable(has(current.current) ? current.current : first);
    if (goal.current !== null && has(goal.current)) {
      const id = goal.current;
      goal.current = null;
      reachable(id);
      faceOf(id)?.focus({ preventScroll: true });
    }
  }, [scene, size, stage, looking, clear, goal, reachable, faceOf]);
  const height = scene.map.blocks.find((block) => block.id === opened)?.height;
  useLayoutEffect(() => {
    if (opened !== null) looking.see(opened, isStill());
  }, [opened, height, looking]);

  const zoom = (by: number) => {
    const focused = document.activeElement?.closest<HTMLElement>("[data-block]");
    looking.zoom(by, null, isStill(), focused?.dataset.block ?? null);
  };
  useCommand("map.fit", { keys: "0", run: () => looking.fit(isStill()) });
  useCommand("map.nearer", { keys: "+", run: () => zoom(NEARER) });
  useCommand("map.farther", { keys: "−", run: () => zoom(1 / NEARER) });
  useCommand("focus.map", { run: () => map.current?.focus({ preventScroll: true }) });

  const key = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const at = (event.target as Element).closest<HTMLElement>("[data-block]")?.dataset.block;
    if (event.key === "Escape" && opened !== null) {
      event.preventDefault();
      if (at === opened) faceOf(opened)?.focus({ preventScroll: true });
      return onClose();
    }
    const way = WAYS[event.key];
    if (way && (event.shiftKey || at === undefined)) {
      event.preventDefault();
      return looking.pan(way[0] * STEP, way[1] * STEP, isStill());
    }
    if (at === undefined || !(way || event.key === "Home" || event.key === "End")) return;
    event.preventDefault();
    const next = reach(scene.map, at, event.key);
    // The focus brings the block into view.
    if (next !== null) faceOf(next)?.focus({ preventScroll: true });
  };

  const { map: drawn } = scene;
  const room = useMemo(
    () => ({ "--room": `${Math.round(scene.room.width / scene.header)}px` }) as React.CSSProperties,
    [scene.room.width, scene.header],
  );
  return (
    <section
      ref={map}
      className="lite-map"
      data-region=""
      tabIndex={-1}
      aria-label={t("lite.plan")}
      style={room}
      onKeyDown={key}
      onFocus={({ target }) => {
        const id = target.closest<HTMLElement>("[data-block]")?.dataset.block;
        if (id === undefined) return;
        reachable(id);
        if (target.matches(":focus-visible")) looking.see(id, isStill());
      }}
      onClick={({ target }) => {
        if (opened !== null && !(target as Element).closest("[data-block], button")) onClose();
      }}
    >
      <div ref={ground} className="lite-ground" />
      <div ref={header} className="lite-head-place">
        {props.header(over)}
      </div>
      <MapContext value={acts}>
        <div ref={world} className="lite-world" data-kind={drawn.kind}>
          <svg className="lite-lines" aria-hidden="true">
            <g ref={ahead} className="lite-ahead" />
            <g ref={walked} className="lite-walked" />
          </svg>
          {leaving.size > 0 && (
            <div inert aria-hidden="true">
              {[...leaving].map(([name, part]) => (
                <div key={name}>{part}</div>
              ))}
            </div>
          )}
          {props.children}
        </div>
      </MapContext>
      <div className="lite-foot">
        <IconButton
          icon="fit"
          size={15}
          label={t("lite.fit")}
          keys="0"
          className="lite-fit"
          onClick={() => looking.fit(isStill())}
        />
        {props.foot}
      </div>
    </section>
  );
}

/** Under this name the place of a map is kept while another mode is on screen. */
export const placeOf = (of: string, kind: Layout["kind"]): string =>
  `lite:${kind === "far" ? "far" : "near"}:${of}`;
