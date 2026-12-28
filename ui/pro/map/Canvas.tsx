// The canvas of the map (docs/desktop.md section 12.3): it draws the level and the part of it that
// are looked at, and gives the pointer, the keys and the menu to them. Where things stand is
// calculated in calc/, from where they are looked at in eye.ts.
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import type { FlowGraph } from "../../../shared/flow.ts";
import { ContextMenu, names } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { watchHands } from "../../lite/hands.ts";
import { useCommand } from "../../state/keys.ts";
import { usePlace } from "../../state/view.ts";
import { useFileRows } from "../file.tsx";
import { markFile, selectFile, selectNothing } from "../state.ts";
import { callLines } from "./calc/calls.ts";
import type { MapInput, Rect, Size } from "./calc/types.ts";
import { OWN, visibleCode, type Level, type Levels } from "./calc/view.ts";
import { eye, useEye, type Drawn, type Scene } from "./eye.ts";
import { Files, placeOf } from "./Files.tsx";
import { keeperOf, type Keeper } from "./keeper.ts";
import { idOf, List } from "./List.tsx";
import { Names } from "./Names.tsx";
import { useSheets, type SheetsOf } from "./changed.ts";
import { Sheets } from "./Sheets.tsx";
import { fold, useFolds, useShown, type Shown } from "./shown.ts";
import { groupsOf, isWalk, walk, type Stop } from "./walk.ts";
import type { Links } from "./words.ts";

/** How far an arrow key with Shift moves the map. */
const STEP = 60;
const PAN: Record<string, readonly [number, number]> = {
  ArrowUp: [0, STEP],
  ArrowDown: [0, -STEP],
  ArrowLeft: [STEP, 0],
  ArrowRight: [-STEP, 0],
};

/** The size of an element, null until it is on the page. */
function useSize(of: RefObject<HTMLElement | null>): Size | null {
  const [size, setSize] = useState<Size | null>(null);
  useLayoutEffect(() => {
    const element = of.current!;
    const read = () => {
      const [w, h] = [element.clientWidth, element.clientHeight];
      if (w > 0 && h > 0) setSize((was) => (was?.w === w && was.h === h ? was : { w, h }));
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(element);
    return () => watch.disconnect();
  }, [of]);
  return size;
}

/** Who uses whom, file by file. */
function linksOf({ edges, nodes }: FlowGraph): Map<string, Links> {
  const paths = new Map(nodes.map(({ id, path }) => [id, path]));
  const out = new Map<string, { uses: string[]; usedBy: string[] }>();
  const of = (path: string) => {
    let links = out.get(path);
    if (!links) out.set(path, (links = { uses: [], usedBy: [] }));
    return links;
  };
  for (const edge of edges) {
    const [from, to] = [paths.get(edge.from), paths.get(edge.to)];
    if (from === undefined || to === undefined || from === to) continue;
    of(from).uses.push(to);
    of(to).usedBy.push(from);
  }
  return out;
}

/** The layouts of what is shown now. Each is made when its level is looked at. */
function useScene(keeper: Keeper, shown: Shown, sheets: SheetsOf, room: Size | null): Scene | null {
  const { project, name, graph, others, marks, marked, run } = shown;
  const isPast = shown.at !== null;
  const { open, closed } = useFolds(project);
  const { files, uses } = sheets;
  const layoutOf = useMemo(() => {
    if (!room) return null;
    const input: MapInput = {
      ...{ graph, project: name, others, marks, selected: marked, open, closed, run, isPast },
      room: keeper.roomOf(room),
    };
    const made: Partial<Levels> = {};
    const make: { [L in Level]: () => Levels[L] } = {
      names: () => (made.names ??= keeper.names(input)),
      files: () => (made.files ??= keeper.files(input)),
      code: () => (made.code ??= keeper.code({ files, uses, open, room: input.room })),
    };
    return <L extends Level>(level: L): Levels[L] => make[level]();
  }, [keeper, name, graph, others, marks, marked, open, closed, run, isPast, files, uses, room]);
  const isReading = graph.indexing !== null;
  return useMemo(() => {
    if (!layoutOf || !room) return null;
    const isCodeOpen = !keeper.isCodeRead;
    const isOpen = (level: Level) => (level === "code" ? isCodeOpen : isReading);
    return { name: project, room, isOpen, layoutOf };
  }, [keeper, layoutOf, room, isReading, project]);
}

function World({
  shown,
  sheets,
  scene,
  drawn: { level, part },
}: {
  shown: Shown;
  sheets: SheetsOf;
  scene: Scene;
  drawn: Drawn;
}) {
  const { graph, project, uses, isReach, at, marked, isChosen } = shown;
  const chosen = isChosen ? marked : null;
  const clusters = useMemo(() => new Set(graph.clusters.map(({ node }) => node)), [graph]);
  const files = level === "files" ? scene.layoutOf("files") : null;
  const calls = useMemo(() => (files ? callLines(files, uses) : []), [files, uses]);
  const look = { part, chosen, clusters, at };
  if (files) return <Files layout={files} calls={calls} isReach={isReach} {...look} />;
  if (level === "names") return <Names layout={scene.layoutOf("names")} {...look} />;
  const { scope, wanted, linesOf, lastOf } = sheets;
  return (
    <Sheets
      layout={scene.layoutOf("code")}
      {...{ part, chosen, at, project, scope, wanted, linesOf, lastOf }}
    />
  );
}

/** The sheets stay where they are from the moment all that are on screen have their lines. */
function useCodeIsRead(
  keeper: Keeper,
  scene: Scene | null,
  sheets: SheetsOf,
  drawn: Drawn | null,
): void {
  useEffect(() => {
    if (!scene || drawn?.level !== "code" || !sheets.isLinked) return;
    const seen = visibleCode(scene.layoutOf("code"), drawn.part).sheets;
    if (seen.length > 0 && seen.every(({ path }) => sheets.linesOf(path) !== "blank"))
      keeper.codeIsRead();
  }, [keeper, scene, sheets, drawn]);
}

const targetOf = (event: { target: EventTarget }, name: "path" | "open" | "close") =>
  event.target instanceof Element
    ? (event.target.closest<HTMLElement>(`[data-${name}]`)?.dataset[name] ?? null)
    : null;

export function Canvas({ project, graph }: { project: string; graph: FlowGraph }) {
  const canvas = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const ground = useRef<HTMLDivElement>(null);
  const name = useId();
  const room = useSize(canvas);
  const [place, keepPlace] = usePlace(`map:${project}`);
  const drawn = useEye();
  const shown = useShown(project, graph);
  const sheets = useSheets(project, shown.marks, shown.at, drawn?.level === "code");
  const keeper = useMemo(() => keeperOf(project), [project]);
  const scene = useScene(keeper, shown, sheets, room);
  useCodeIsRead(keeper, scene, sheets, drawn);

  const { marked, isChosen, marks, run } = shown;
  const chosen = isChosen ? marked : null;
  /** Where the keys are, and whether they were used last: then it is drawn. */
  const [active, setActive] = useState<string | null>(null);
  const [isByKeys, setByKeys] = useState(false);
  /** The map was moved until nobody sees where they are. */
  const [isAway, setAway] = useState(false);
  const [menuOf, setMenuOf] = useState<string | null>(null);
  const rows = useFileRows(menuOf);

  useLayoutEffect(
    () => eye.open({ world: world.current!, ground: ground.current!, keep: keepPlace }),
    [keepPlace],
  );
  useEffect(
    () =>
      watchHands(canvas.current!, {
        pan: (dx, dy) => eye.pan(dx, dy),
        zoom: (by, at) => eye.zoom(by, at),
      }),
    [],
  );
  const first = useRef(place);
  useLayoutEffect(() => {
    if (scene) eye.settle(scene, first.current);
  }, [scene]);
  const level = drawn?.level;
  useLayoutEffect(() => {
    if (level) eye.drawn(level);
  }, [level]);
  const isReady = drawn !== null;
  useEffect(() => {
    if (isReady) eye.mark(marked);
  }, [isReady, marked]);
  // After the last answer the focus comes here from the card, to the file it was about.
  useCommand("focus.map", {
    run: () => {
      canvas.current?.focus({ preventScroll: true });
      if (marked !== null) eye.centre(marked);
    },
  });

  const clusters = useMemo(() => new Set(graph.clusters.map(({ node }) => node)), [graph]);
  const links = useMemo(() => linksOf(graph), [graph]);
  const layout = scene && level ? scene.layoutOf(level) : null;
  const groups = useMemo(
    () => (level && layout ? groupsOf(level, layout, clusters) : []),
    [level, layout, clusters],
  );
  const stops = useMemo(() => {
    const all = new Map<string, Stop>();
    for (const group of groups) for (const stop of group.stops) all.set(stop.key, stop);
    return all;
  }, [groups]);
  /** Without a place of its own the cursor stands at the marked file. */
  const cursor = stops.get(active ?? "") ?? stops.get(marked ?? "") ?? groups[0]?.stops[0] ?? null;

  const held = isByKeys ? (cursor?.key ?? null) : null;
  useEffect(() => eye.hold(held), [held]);

  const open = (path: string) => {
    eye.found(path);
    selectFile(path);
  };
  const act = ({ key, kind }: Stop) => {
    if (kind === "file") open(key);
    if (kind === "open" || kind === "close")
      fold(project, key.slice(kind.length + 1), kind === "open");
  };
  const click = (event: MouseEvent) => {
    const [path, toOpen, toClose] = (["path", "open", "close"] as const).map((one) =>
      targetOf(event, one),
    );
    // A row that opens the rest stands inside a sheet that is a file itself.
    if (toOpen != null) return fold(project, toOpen, true);
    if (toClose != null) return fold(project, toClose, false);
    if (path == null) return selectNothing();
    setActive(path);
    open(path);
  };

  /** Shift F10 and the menu key mean the file at the cursor, and its menu opens there. */
  const menuAtCursor = () => {
    const at = cursor?.kind === "file" ? eye.onCanvas(cursor.rect) : null;
    if (!at || !cursor) return;
    const { left, top } = canvas.current!.getBoundingClientRect();
    byKeys.current = cursor.key;
    canvas.current!.dispatchEvent(
      new window.MouseEvent("contextmenu", {
        ...{ bubbles: true, cancelable: true, button: 2 },
        clientX: left + Math.max(0, at.x) + 24,
        clientY: top + at.y + Math.min(at.h, 24),
      }),
    );
  };
  const byKeys = useRef<string | null>(null);
  const menu = (event: MouseEvent) => {
    const path = byKeys.current ?? targetOf(event, "path");
    byKeys.current = null;
    // On empty ground there is nothing a menu could be about.
    if (path === null) return event.preventDefault();
    eye.found(path);
    markFile(path);
    setMenuOf(path);
  };
  /** A finger that rests on a file opens the menu without an event of its own. */
  const press = (event: PointerEvent) => {
    setByKeys(false);
    if (event.pointerType === "mouse") return;
    const path = targetOf(event, "path");
    if (path === null) event.preventDefault();
    else setMenuOf(path);
  };

  /** The ring stands around what the keys are at, so that has to be in sight. */
  const focused = ({ currentTarget, target }: FocusEvent) => {
    const isSeen = target === currentTarget && currentTarget.matches(":focus-visible");
    setByKeys(isSeen);
    if (isSeen && cursor) eye.seePlace(cursor.rect);
  };

  const key = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget || event.ctrlKey || event.altKey || event.metaKey)
      return;
    const pan = event.shiftKey ? PAN[event.key] : undefined;
    if (pan) eye.pan(...pan);
    else if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) menuAtCursor();
    else if (event.shiftKey) return;
    else if (isWalk(event.key)) {
      setByKeys(true);
      const own = links.get(cursor?.key ?? "");
      const next =
        cursor &&
        walk(
          groups,
          cursor.key,
          event.key,
          new Set([...(own?.uses ?? []), ...(own?.usedBy ?? [])]),
        );
      if (next) {
        setActive(next.key);
        eye.seePlace(next.rect);
      }
    } else if (event.key === "Enter" || event.key === " ") {
      if (cursor) act(cursor);
      // As a click on empty ground.
    } else if (event.key === "Escape" && chosen !== null) selectNothing();
    else return;
    event.preventDefault();
  };

  return (
    <ContextMenu rows={rows} label={menuOf ?? undefined}>
      <div
        ref={canvas}
        className="map-canvas"
        role="tree"
        tabIndex={0}
        aria-label={t("map.name")}
        aria-activedescendant={cursor ? idOf(name, cursor.key) : undefined}
        data-keys={isByKeys || undefined}
        data-at={(cursor !== null && !isAway) || undefined}
        onClick={click}
        onContextMenu={menu}
        onPointerDown={press}
        onKeyDown={key}
        onFocus={focused}
        onBlur={() => setByKeys(false)}
      >
        <div ref={ground} className="map-ground" />
        <div
          ref={world}
          className={names("map-world", drawn && `map-at-${drawn.level}`)}
          aria-hidden="true"
        >
          {scene && drawn && <World shown={shown} sheets={sheets} scene={scene} drawn={drawn} />}
          {cursor && drawn && (
            <Cursor
              rect={cursor.rect}
              scale={drawn.percent / 100 / OWN[drawn.level]}
              onAway={setAway}
            />
          )}
        </div>
        <List {...{ name, groups, marks, links, run, chosen }} active={cursor?.key ?? null} />
      </div>
    </ContextMenu>
  );
}

/** The ring around what the keys are at. It is 2 px however small the map is drawn (section 15.4). */
function Cursor({
  rect,
  scale,
  onAway,
}: {
  rect: Rect;
  scale: number;
  onAway: (isAway: boolean) => void;
}) {
  const ring = useRef<HTMLElement>(null);
  // The map moves without a render (`eye.ts`): the browser says when the place leaves the canvas.
  useEffect(() => {
    const watch = new IntersectionObserver(
      (seen) => {
        const { isIntersecting, boundingClientRect } = seen.at(-1)!;
        // Without a size it is not drawn: nobody uses the keys.
        onAway(!isIntersecting && boundingClientRect.width > 0);
      },
      { root: ring.current!.closest(".map-canvas") },
    );
    watch.observe(ring.current!);
    return () => watch.disconnect();
  }, [onAway]);
  const style = { ...placeOf(rect), "--map-scale": scale } as CSSProperties;
  return <i ref={ring} className="map-cursor" style={style} />;
}
