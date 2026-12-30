// The board of the canvas (docs/canvas-timeline.md section 12): the dotted ground that moves, the
// hands that move it, and what floats on it. It measures the plan that lies on it and does not know
// what is drawn there.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useData, useProject } from "../../state/data.ts";
import { useCommand } from "../../state/keys.ts";
import { useHostReady } from "../../state/shell.ts";
import { names } from "../../base/names.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { watchHands } from "../../lite/hands.ts";
import { useSize } from "../../lite/work.ts";
import type { Scene } from "../../scene/types.ts";
import { useScene } from "../../scene/use.ts";
import { MEASURES } from "../big/boxes.ts";
import { useHasEnded } from "../big/ended.ts";
import { Filter } from "../big/Filter.tsx";
import { SmallMap } from "../big/SmallMap.tsx";
import { PANEL_OVER, PANEL_ROOM } from "../measures.ts";
import { barAt } from "../say/place.ts";
import { Talk } from "../say/Talk.tsx";
import { useCanvas, type Level } from "../state.ts";
import { Empty, useEmpty } from "./Empty.tsx";
import {
  centred,
  fitting,
  inView,
  keptIn,
  levelOf,
  levelsOf,
  liesOver,
  nextLevel,
  percentAt,
  restOf,
  rowsLieUnder,
  type Size,
} from "./moves.ts";
import { Percent } from "./Percent.tsx";
import { besideZoom } from "./fit.ts";
import { Follow, Levels } from "./Pills.tsx";
import "./board.css";

/** The dots of the ground begin so far from the corner of the plan. */
const DOTS = { x: 10, y: 6 };
/** A turn of the wheel with Ctrl, or a pinch, by which the next level is shown. */
const TURN = 60;
const PINCH = 1.3;
/** Where the pill of the conversation begins, by the width of the window (SPEC.md 7.1). */
const followAt = (width: number) => (width < 800 ? 270 : width < PANEL_OVER ? 300 : 424);

/** Where the filter of a plan of many features begins. */
const filterAt = (width: number) => (width < 800 ? 270 : 300);

/** What the board needs of the plan. */
const planOf = (scene: Scene | null) =>
  scene && {
    features: scene.features.map(({ steps }) => steps.length),
    /** The step the closest level begins with. */
    first: scene.steps.find(({ look }) => look === "doing")?.id ?? scene.steps[0]?.id ?? null,
  };

/** A block or the head of a feature, by its ID. */
const partOf = (world: HTMLElement, id: string | null): HTMLElement | null =>
  [...world.querySelectorAll<HTMLElement>("[data-step], [data-feature]")].find(
    ({ dataset }) => (dataset.step ?? dataset.feature) === id,
  ) ?? null;

/** Where something stands on the plan, wherever the plan is on its way to. */
function boxOf(part: HTMLElement, world: HTMLElement) {
  let [x, y] = [0, 0];
  for (
    let at: HTMLElement | null = part;
    at && at !== world;
    at = at.offsetParent as HTMLElement | null
  ) {
    x += at.offsetLeft;
    y += at.offsetTop;
  }
  return { x, y, width: part.offsetWidth, height: part.offsetHeight };
}

/** `children` is the world that lies on the ground: the plan at the level that is shown. */
export function Board({ children }: { children: ReactNode }) {
  useLanguage();
  const project = useProject()?.id ?? null;
  const known = useData((data) => project !== null && data.plans[project] !== undefined);
  const plan = useScene("waits", planOf);
  const empty = useEmpty();
  if (empty)
    return (
      <section
        className="cv-board"
        data-region=""
        tabIndex={-1}
        aria-label={t("canvas.board.empty")}
      >
        <Empty isCalled={empty.isCalled} />
        {/* One that ended is gone on with from its pill, so the pill stays (docs/inside.md 3). */}
        {empty.hasTalk && <Floating />}
      </section>
    );
  return (
    <Ground key={project} features={plan?.features ?? []} first={plan?.first ?? null}>
      {known ? children : null}
    </Ground>
  );
}

/** The conversation alone, where no plan can be made larger or smaller. */
function Floating() {
  const [frame, setFrame] = useState<HTMLElement | null>(null);
  const width = useSize(frame)?.width ?? 0;
  return (
    <div ref={setFrame} className="cv-float">
      <Talk place={barAt(width, 36)}>
        {(call, message) => <Follow left={36} {...{ width, call, message }} />}
      </Talk>
    </div>
  );
}

interface GroundProps {
  features: readonly number[];
  first: string | null;
  children: ReactNode;
}

function Ground({ features, first, children }: GroundProps) {
  const [section, setSection] = useState<HTMLElement | null>(null);
  const [ground, setGround] = useState<HTMLElement | null>(null);
  const [world, setWorld] = useState<HTMLElement | null>(null);
  const [hud, setHud] = useState<HTMLElement | null>(null);
  const [levels, setLevels] = useState<HTMLElement | null>(null);
  const board = useSize(section) ?? { width: 0, height: 0 };
  const size = useSize(world) ?? { width: 0, height: 0 };
  const hudWidth = useSize(hud)?.width ?? 0;
  const zoomWidth = useSize(levels)?.width ?? 0;
  const { zoom, place, focus, step, set } = useCanvas();
  const isAway = !useHostReady();

  const level = levelOf(zoom, features.length);
  const isWide = board.width >= PANEL_OVER;
  const free = board.width - (isWide ? PANEL_ROOM : 0);
  const isLarge = level === 35 || level === 70;
  const hasEnded = useHasEnded();
  const hasFilter = isLarge && !hasEnded;
  const pillAt = besideZoom(hasFilter ? filterAt(board.width) : followAt(board.width), zoomWidth);
  const left = percentAt(features.length, free, isWide);
  /** How far the percentage reaches beside the first block. That of a large plan stands above all. */
  const percent = isLarge ? 0 : left + hudWidth;
  /** The size of the plan at 100 %, which fitting asks for at every level. */
  const [whole, setWhole] = useState<Size | null>(null);
  if (level === 100 && size.width > 0 && whole !== size) setWhole(size);

  /** At the closest level the board begins at one step: null at every other one. */
  const [near, setNear] = useState<{ x: number; y: number } | null>(null);
  const about = level === 200 ? (focus ?? first) : null;
  useLayoutEffect(() => {
    const part = about !== null && world ? partOf(world, about) : null;
    const next = part && world ? centred(boxOf(part, world), free, board.height) : null;
    setNear((now) => (now?.x === next?.x && now?.y === next?.y ? now : next));
  }, [about, world, free, board.height, size.width, size.height]);
  const at = place ?? near ?? restOf(size, free, percent);

  /** It goes to its first place at once, and to every later one in a movement. */
  const [isPlaced, setPlaced] = useState(false);
  const isMeasured = size.width > 0;
  useEffect(() => {
    if (!isMeasured) return;
    const frame = requestAnimationFrame(() => setPlaced(true));
    return () => cancelAnimationFrame(frame);
  }, [isMeasured]);

  const go = (next: Level | null, to: string | null = null) => {
    if (next !== null) set({ zoom: next, place: null, step: null, focus: to ?? step ?? focus });
  };
  const by = (way: -1 | 1, to: string | null = null) =>
    go(nextLevel(level, way, features.length), to);
  const pan = (dx: number, dy: number) =>
    set({ place: keptIn({ x: at.x + dx, y: at.y + dy }, size, free, board.height) });
  const fit = () =>
    set({
      zoom: fitting(whole, { free, height: board.height }, features),
      place: null,
      step: null,
    });

  // The hands are watched once and do what is right now. Several can come before the next picture.
  const hands = useRef({ pan, by });
  useLayoutEffect(() => {
    hands.current = { pan, by };
  });
  useEffect(() => {
    if (!section || !ground) return;
    let [turned, pinched] = [0, 1];
    const stop = watchHands(ground, {
      pan: (dx, dy) => hands.current.pan(dx, dy),
      zoom(much, { x, y }) {
        pinched *= much;
        if (pinched < PINCH && pinched > 1 / PINCH) return;
        const { left, top } = ground.getBoundingClientRect();
        const to = document.elementFromPoint(left + x, top + y);
        hands.current.by(pinched > 1 ? 1 : -1, stepAt(to));
        pinched = 1;
      },
    });
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const line = [1, 16, 400][event.deltaMode] ?? 1;
      const [dx, dy] = [event.deltaX * line, event.deltaY * line];
      if (event.ctrlKey || event.metaKey) {
        turned += dy;
        if (Math.abs(turned) <= TURN) return;
        hands.current.by(turned < 0 ? 1 : -1, stepAt(event.target));
        turned = 0;
      } else if (event.shiftKey) hands.current.pan(-(dx || dy), 0);
      else hands.current.pan(-dx, -dy);
    };
    section.addEventListener("wheel", wheel, { capture: true, passive: false });
    return () => {
      stop();
      section.removeEventListener("wheel", wheel, { capture: true });
    };
  }, [section, ground]);

  useCommand("map.fit", { keys: "0", run: fit });
  useCommand("map.nearer", { keys: "+", run: () => by(1) });
  useCommand("map.farther", { keys: "−", run: () => by(-1) });
  useCommand("focus.map", { run: () => section?.focus({ preventScroll: true }) });

  const [smaller, larger] = ([-1, 1] as const).map((way) => nextLevel(level, way, features.length));
  return (
    <section
      ref={setSection}
      className="cv-board"
      data-region=""
      tabIndex={-1}
      aria-label={t("canvas.board")}
      data-away={isAway ? "" : undefined}
    >
      {/* The hands are those of the pointer: the keys have the buttons and the focus. */}
      <div
        ref={setGround}
        className={names("cv-ground", isPlaced && "cv-eases")}
        style={{ backgroundPosition: `${at.x + DOTS.x}px ${at.y + DOTS.y}px` }}
        onClick={({ target }) => {
          if (step !== null && !(target as Element).closest("[role=button], button"))
            set({ step: null });
        }}
        onDoubleClick={({ target }) => {
          const to = stepAt(target);
          const closest = levelsOf(features.length).at(-1)!;
          if (to !== null && closest !== level) go(closest, to);
        }}
        onFocus={({ target }) => {
          if (!world?.contains(target) || !target.matches(":focus-visible")) return;
          const next = inView(at, boxOf(target as HTMLElement, world), {
            free,
            height: board.height,
          });
          if (next.x !== at.x || next.y !== at.y) set({ place: next });
        }}
      >
        <div
          ref={setWorld}
          className="cv-moves"
          style={{ transform: `translate(${at.x}px, ${at.y}px)` }}
        >
          {children}
        </div>
        {/* On the ground, so that the board can be dragged there too. */}
        <Percent
          ref={setHud}
          left={left}
          // At 200 % the blocks are so wide that one lies below it: the reference always backs it there.
          isOver={
            level === 200 ||
            (place !== null &&
              (isLarge
                ? rowsLieUnder(at, MEASURES[level].top)
                : level >= 100 && liesOver(at, size, percent)))
          }
        />
      </div>
      <Levels
        ref={setLevels}
        level={level}
        onSmaller={smaller ? () => go(smaller) : null}
        onLarger={larger ? () => go(larger) : null}
        onFit={fit}
      />
      <Talk place={barAt(board.width, pillAt)}>
        {(call, message) =>
          hasFilter ? (
            <Filter left={pillAt} width={board.width} message={message} />
          ) : (
            <Follow left={pillAt} width={board.width} isLarge={isLarge} {...{ call, message }} />
          )
        }
      </Talk>
      {hasFilter && isWide && (
        <SmallMap level={level} at={at} room={{ width: free, height: board.height }} />
      )}
    </section>
  );
}

/** The step under the pointer. */
const stepAt = (target: EventTarget | null): string | null =>
  target instanceof Element
    ? (target.closest<HTMLElement>("[data-step]")?.dataset.step ?? null)
    : null;
