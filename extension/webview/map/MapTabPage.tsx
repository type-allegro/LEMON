// The `Project Map` editor tab (`lemon.mapPanel`, docs/extension.md section 12.8) and the embedded
// `MapPage` mounted inside the session window on `Alt+M` (section 6.4, P15).
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type WheelEvent,
} from "react";
import { limitNotice } from "../../src/mapLimit";
import type { FlowGraph, FlowImpact, FlowNode } from "../../src/shared/flow";
import type { Coded } from "../../src/shared/journal";
import type { FromWebview, MapTabState } from "../../src/shared/messages";
import type { PageProps } from "../App";
import { HostNotice } from "../HostNotice";
import { t, tc } from "../l10n";
import { heirOf } from "./focus";
import {
  computeFullLayout,
  firstView,
  fitDown,
  fitGroups,
  groupLabelPath,
  isTopEntry,
  type PlacedNode,
  pathStepLines,
} from "./layout";
import { IndexingStatus } from "./Indexing";
import { LegendBox } from "./LegendBox";
import {
  nodeName as localizedNodeName,
  namedText,
  otherTitle,
  shortPath,
  unplacedEntry,
} from "./names";
import {
  actorClass,
  actorLetter,
  indexOverlays,
  keepTimesWhole,
  type LiveTouch,
  localizedKind,
  localizedTool,
  shortName,
  shownTests,
  staleSince,
  tcWhole,
  testsBox,
  testsWords,
} from "./overlays";
import { mapWritesOff, SidePanel } from "./SidePanel";
import { Toolbar } from "./Toolbar";
import "./map.css";

/** Maximum visible boxes allowed when expanding folders/modules (section 12.8, P3). */
export const MAX_VISIBLE_NODES = 300;

/** The height of the strip of the agent path under the canvas, on one line (`.lm-path-strip`). */
const PATH_STRIP_H = 40;
/** The room under the map's lowest box that is part of what the canvas shows and scrolls. */
const MAP_FOOT = 12;

/** The width the layout spreads over, and what it was measured for. */
export interface LayoutWidth {
  key: string;
  main: number;
  width: number;
}

/**
 * The width the layout spreads over: the canvas as wide as it is (G8-DESIGN-7 P1-2: the side
 * panel's width was taken off with no panel open, and the session window's map fell into one
 * column). While the view follows the agent (`manual` false) that is the canvas now, beside the
 * side panel of a tab that opened on a box. Once the person holds the view, selecting a box never
 * moves the boxes: the panel takes its width from the canvas, whose right end is a scroll away
 * then, and the map takes back the width a closing panel leaves. Another map, level or window size starts again.
 */
export function layoutWidth(
  last: LayoutWidth,
  now: { key: string; main: number; canvas: number; manual: boolean },
): LayoutWidth {
  const same = last.key === now.key && last.main === now.main;
  const width = now.manual && same ? Math.max(last.width, now.canvas) : now.canvas;
  return same && last.width === width ? last : { key: now.key, main: now.main, width };
}

export interface MapPageProps extends PageProps<MapTabState> {
  /** True when rendered inside the session window (`Alt+M`, P15). */
  embedded?: boolean;
  /** Called when the person presses `Open in tab` from the embedded session window map page. */
  onOpenInTab?: () => void;
}

/** What a box with nothing to say says: no change in the toolbar's activity window (section 12.7). */
const UNCHANGED: Record<MapTabState["activity"], string> = {
  hour: "map.panel.unchangedHour",
  today: "map.panel.unchangedToday",
  day: "map.panel.unchangedDay",
  week: "map.panel.unchangedWeek",
};

/** How many characters the folder line of an `Other files` node shows (`.config/…/hooks`). */
const OTHER_FOLDER_CHARS = 22;

/**
 * The folder an `Other files` node holds the files of (`o:<folder>/`), empty for the workspace
 * root's. The node's title is `Other files`; its folder is a line of its own, shortened in the
 * middle so that the folder's own name stays (G8-DESIGN-2 N-P1-4: `Other files in .c···`).
 */
function otherFolder(n: FlowNode): string {
  return n.level === "other" ? n.path.replace(/\/+$/, "") : "";
}

/**
 * The name a node's live line gives what an agent edits or reads there (section 12.7): the file,
 * when the extension sent it (G8-DESIGN-2 N-P2-26: `Claude Code editing commands` named the node,
 * and `editing Other files` the English group name), else the node's name in the person's language
 * (K-5).
 */
function touchedName(path: string | undefined, n: FlowNode): string {
  return path ? shortName(path) : localizedNodeName(n);
}

/**
 * What an agent does at a file box: the box is the file, so its line does not name it again, as
 * the mockup writes it (`map-files-*.png`: `Editing lines 28–30`, `Read at 05:38`). The module
 * level's sentence (`Claude Code editing monthly.js`) named the file under its own title, and took
 * two lines (G8-DESIGN-4 N4-P2-28).
 */
function fileLive(touch: LiveTouch, kind: "edit" | "read"): string {
  if (kind === "read") return keepTimesWhole(t("map.node.readAt", { time: touch.at }), [touch.at]);
  const tool = localizedTool(touch.tool);
  if (!touch.lines) return t("map.node.editingHere", { tool });
  const [from, to] = touch.lines;
  return from === to
    ? t("map.node.editingLineHere", { tool, line: from })
    : t("map.node.editingLinesHere", { tool, from, to });
}

function nodeIconClass(level: FlowNode["level"]): string {
  switch (level) {
    case "file":
    case "asset":
      return "codicon-file";
    case "cluster":
      return "codicon-layers";
    case "tests":
      return "codicon-beaker";
    case "other":
      return "codicon-file";
    case "external":
      return "codicon-package";
    default:
      return "codicon-folder";
  }
}

function impactedNodeIds(nodes: readonly FlowNode[], impact: FlowImpact): Set<string> {
  const paths = new Set<string>([
    impact.start.path,
    ...impact.files.map((f) => f.path),
    ...impact.tests.map((tr) => tr.path),
    ...impact.entries,
  ]);
  const modIds = new Set<string>(impact.modules.map((m) => m.node));
  const hit = new Set<string>();
  for (const n of nodes) {
    if (n.open) continue;
    if (modIds.has(n.id) || paths.has(n.path)) {
      hit.add(n.id);
      continue;
    }
    if (n.level === "tests" && n.tests?.some((tr) => paths.has(tr.path))) {
      hit.add(n.id);
      continue;
    }
    if (n.path !== "" && (n.level === "module" || n.level === "folder" || n.level === "cluster")) {
      for (const p of paths) {
        if (p.startsWith(n.path + "/")) {
          hit.add(n.id);
          break;
        }
      }
    }
  }
  return hit;
}

function excludedSummary(patterns: readonly string[]): string {
  if (patterns.length === 0) return "";
  if (patterns.length <= 2) return patterns.join(", ");
  return t("map.excluded.andMore", { list: patterns.slice(0, 2).join(", ") });
}

/**
 * The files `package.json` names and the map draws no entry for (section 12.4): the first in full, the
 * number of the others, and all of them in the tooltip.
 */
function UnplacedEntries({ graph }: { graph: FlowGraph }) {
  const [first, ...others] = (graph.unplacedEntries ?? []).map(unplacedEntry);
  if (first === undefined) return null;
  return (
    <div
      className="lm-excluded lm-unplaced"
      title={[first, ...others, t("map.entry.unplacedWhy")].join("\n")}
    >
      <span className="codicon codicon-warning" aria-hidden="true" />
      <span>
        {others.length > 0 ? t("map.entry.unplacedMore", { first, count: others.length }) : first}
      </span>
    </div>
  );
}

export function MapPage({ state, api, subscribe, embedded = false, onOpenInTab }: MapPageProps) {
  const uid = useId().replace(/:/g, "");
  const { graph, overlays, selected, node: nodeResult, toggles, workspace, host } = state;

  const mainRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const nodeRefs = useRef(new Map<string, HTMLButtonElement>());
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null,
  );

  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [panning, setPanning] = useState(false);
  const [impactActive, setImpactActive] = useState(false);
  const [localNotice, setLocalNotice] = useState<Coded | null>(null);
  // The sizes of the main area and of the canvas, measured; zero before layout (and in tests).
  const [size, setSize] = useState({ main: 0, vw: 0, vh: 0 });
  // True once the person pans, zooms, fits or clicks in the canvas: the first view stops
  // following the agent then, until another workspace or level opens.
  const [manualView, setManualView] = useState(false);
  const viewKey = `${host}|${workspace.id}|${graph.level}`;
  useEffect(() => {
    setManualView(false);
  }, [viewKey]);

  useLayoutEffect(() => {
    const main = mainRef.current;
    const vp = viewportRef.current;
    if (!main || !vp) return;
    const measure = () => {
      const next = { main: main.clientWidth, vw: vp.clientWidth, vh: vp.clientHeight };
      setSize((prev) =>
        prev.main === next.main && prev.vw === next.vw && prev.vh === next.vh ? prev : next,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    observer.observe(vp);
    return () => observer.disconnect();
  }, []);

  // Reset impact highlight when selection changes.
  useEffect(() => {
    setImpactActive(false);
  }, [selected]);

  // Clear local notice whenever a fresh host state arrives with a new notice or graph revision.
  useEffect(() => {
    setLocalNotice(null);
  }, [state.notice, graph.revision, graph.nodes.length]);

  const [spread, setSpread] = useState<LayoutWidth>({ key: "", main: 0, width: 0 });
  const nextSpread = layoutWidth(spread, {
    key: viewKey,
    main: size.main,
    canvas: size.vw,
    manual: manualView,
  });
  if (nextSpread !== spread) setSpread(nextSpread);
  const spreadWidth = nextSpread.width;
  // The layers spread down the canvas too (P2-8: the bottom half stayed empty), less the strip of
  // the agent's path whether or not it shows now: a path that comes or goes moves no box.
  const pathShown =
    toggles.path &&
    overlays.path !== null &&
    overlays.path.nodes.length > 0 &&
    graph.nodes.length > 0;
  const spreadHeight = Math.max(0, size.vh > 0 ? size.vh - (pathShown ? 0 : PATH_STRIP_H) : 0);
  const layout = useMemo(
    () =>
      computeFullLayout(graph, {
        ...(spreadWidth > 0 ? { width: spreadWidth } : {}),
        ...(spreadHeight > 0 ? { height: spreadHeight } : {}),
      }),
    [graph, spreadWidth, spreadHeight],
  );
  // The boxes as tall as they are drawn: a box grows below its layout height for what an agent
  // does there now, and the group around it grows with it (N-P2-22). jsdom draws nothing: 0.
  const [drawnHeights, setDrawnHeights] = useState<ReadonlyMap<string, number>>(new Map());
  useLayoutEffect(() => {
    const next = new Map<string, number>();
    for (const [id, el] of nodeRefs.current) {
      if (el.offsetHeight > 0) next.set(id, el.offsetHeight);
    }
    setDrawnHeights((prev) =>
      prev.size === next.size && [...next].every(([id, h]) => prev.get(id) === h) ? prev : next,
    );
  });
  const fitted = useMemo(() => fitGroups(layout, drawnHeights), [layout, drawnHeights]);
  // The map as far down as its lowest box, for the views that show it whole.
  const content = useMemo(
    () => ({ ...layout, height: fitGroups(layout, new Map()).bottom + MAP_FOOT }),
    [layout],
  );
  const indexed = useMemo(() => indexOverlays(overlays), [overlays]);

  const nodeById = useMemo(() => {
    const map = new Map<string, FlowNode>();
    for (const n of graph.nodes) map.set(n.id, n);
    return map;
  }, [graph.nodes]);

  const placedById = useMemo(() => {
    const map = new Map<string, PlacedNode>();
    for (const pn of layout.nodes) map.set(pn.node.id, pn);
    return map;
  }, [layout.nodes]);

  // Save presentation-only state (never mutates host data).
  useEffect(() => {
    api.setState({
      host,
      workspace: workspace.id,
      level: graph.level,
      open: graph.nodes.filter((n) => n.open).map((n) => n.id),
      selected,
      activity: state.activity,
      pan,
      zoom,
    });
  }, [api, host, workspace.id, graph.level, graph.nodes, selected, state.activity, pan, zoom]);

  const post = useCallback((message: FromWebview) => api.postMessage(message), [api]);

  const handleFit = useCallback(() => {
    setManualView(true);
    const vp = viewportRef.current;
    if (!vp || content.width === 0 || content.height === 0) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const vw = vp.clientWidth;
    const vh = vp.clientHeight;
    if (vw <= 0 || vh <= 0) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const nextZoom = Math.min(
      1,
      Math.max(0.35, Math.min((vw - 16) / content.width, (vh - 16) / content.height)),
    );
    setZoom(Math.round(nextZoom * 100) / 100);
    setPan({
      x: Math.max(0, Math.round((vw - content.width * nextZoom) / 2)),
      y: Math.max(0, Math.round((vh - content.height * nextZoom) / 2)),
    });
  }, [content.width, content.height]);

  // The box, or the label of an opened one, that has the keyboard's focus. When the map no longer
  // draws it, the focus goes to the box that holds now what it held (G8-DESIGN-8 P2-7: it was lost,
  // and `←` did nothing). Not while another part of the editor has the focus: the box was told so.
  const focusedBox = useRef<string | null>(null);
  const nodesBefore = useRef(nodeById);
  const heirTakesFocus = useRef(false);
  useLayoutEffect(() => {
    const was = nodesBefore.current;
    nodesBefore.current = nodeById;
    const id = focusedBox.current;
    if (id === null || document.activeElement !== document.body) return;
    focusedBox.current = null;
    const heir = heirOf(id, was, { nodes: nodeById, order: layout.tabOrder });
    heirTakesFocus.current = true;
    if (heir) nodeRefs.current.get(heir)?.focus({ preventScroll: true });
    heirTakesFocus.current = false;
  }, [nodeById, layout.tabOrder]);
  const boxFocused = (pn: PlacedNode) => {
    focusedBox.current = pn.node.id;
    // A view that follows the agent goes on following when a refresh replaces the focused box.
    if (manualView || !heirTakesFocus.current) showBox(pn);
  };
  const focusLeft = () => {
    focusedBox.current = null;
  };

  // Respond to extension key/focus signals (`Ctrl+F`, focus node).
  useEffect(() => {
    return subscribe((signal) => {
      if (signal.type === "key" && signal.command === "find") {
        findInputRef.current?.focus();
        findInputRef.current?.select();
      } else if (
        signal.type === "focus" &&
        typeof signal.target === "object" &&
        "node" in signal.target
      ) {
        const el = nodeRefs.current.get(signal.target.node);
        el?.focus();
      }
    });
  }, [subscribe]);

  // In the session window the map shares the page: `Ctrl+F` finds in the map from anywhere on it.
  useEffect(() => {
    if (!embedded) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "f") return;
      e.preventDefault();
      findInputRef.current?.focus();
      findInputRef.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded]);

  // Local Ctrl+F / Cmd+F inside the webview focuses the Find box.
  const handleRootKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }
  };

  const requestOpen = useCallback(
    (node: FlowNode) => {
      const visibleNow = layout.nodes.length;
      const estimatedExtra =
        node.level === "module"
          ? Math.max(0, node.files - 1)
          : Math.max(0, (node.modules || node.files) - 1);
      if (visibleNow + estimatedExtra > MAX_VISIBLE_NODES) {
        const boxes = visibleNow + estimatedExtra;
        setLocalNotice(limitNotice(graph, node.id, boxes, estimatedExtra + 1));
        return;
      }
      setLocalNotice(null);
      post({ type: "mapOpen", host, workspace: workspace.id, node: node.id });
    },
    [layout.nodes.length, graph, post, host, workspace.id],
  );

  const requestClose = useCallback(
    (nodeId: string) => {
      setLocalNotice(null);
      post({ type: "mapClose", host, workspace: workspace.id, node: nodeId });
    },
    [post, host, workspace.id],
  );

  const handleNodeKeyDown = (e: KeyboardEvent<HTMLButtonElement>, node: FlowNode) => {
    const order = layout.tabOrder;
    const idx = order.indexOf(node.id);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const nextId = order[(idx + 1) % order.length];
      if (nextId) nodeRefs.current.get(nextId)?.focus();
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      const prevId = order[(idx - 1 + order.length) % order.length];
      if (prevId) nodeRefs.current.get(prevId)?.focus();
      return;
    }
    // Opening and closing take the view, as they do with the pointer: the focus moves on.
    if (e.key === "ArrowRight") {
      e.preventDefault();
      if (!node.openable) return;
      setManualView(true);
      requestOpen(node);
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (node.parent && nodeById.get(node.parent)?.open) {
        setManualView(true);
        requestClose(node.parent);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      setImpactActive(false);
      post({ type: "mapSelect", host, workspace: workspace.id, node: null });
    }
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // Any click in the canvas (a node too) keeps the view where the person sees it: selecting a
    // node opens the side panel, and the boxes must not move under the pointer.
    setManualView(true);
    if ((e.target as HTMLElement).closest("button, input, select, a")) return;
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
    setPanning(true);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    setPan({
      x: drag.origX + (e.clientX - drag.startX),
      y: drag.origY + (e.clientY - drag.startY),
    });
  };

  const handlePointerUp = () => {
    dragRef.current = null;
    setPanning(false);
  };

  // The canvas scrolls where the map is larger than it (G8-DESIGN-5 N5-P1-3): the first view zooms
  // out no further than its text stays legible, and the rest of the map is a scroll away. The wheel
  // scrolls it (with Shift across), as an editor does; with Ctrl or Cmd, or a pinch, it zooms.
  const scrollRoom = { w: size.vw, h: size.vh };
  // The empty room under the map's lowest box is no reason to scroll (G8-DESIGN-7 P2-1), nor are a
  // few px it can move up by: the wheel still moves it so far, with no bar.
  const down = fitDown(layout, fitted.bottom, zoom, scrollRoom.h);
  const mapSize = {
    w: layout.width * zoom,
    h: down.fits ? scrollRoom.h + down.up : (fitted.bottom + MAP_FOOT) * zoom,
  };
  // The pan `p` kept on the map; along a side where the map fits the canvas, it stays at `from`.
  const clampPan = (p: { x: number; y: number }, from: { x: number; y: number }) => {
    const axis = (at: number, was: number, map: number, room: number) =>
      map <= room ? was : Math.round(Math.min(0, Math.max(room - map, at)));
    return {
      x: axis(p.x, from.x, mapSize.w, scrollRoom.w),
      y: axis(p.y, from.y, mapSize.h, scrollRoom.h),
    };
  };
  // The canvas got more room (a closing side panel, a larger window): a map the person scrolled
  // comes back into it, instead of staying cut at one side beside empty room at the other.
  const lastRoom = useRef(scrollRoom);
  useLayoutEffect(() => {
    const was = lastRoom.current;
    lastRoom.current = scrollRoom;
    if (!manualView || (scrollRoom.w <= was.w && scrollRoom.h <= was.h)) return;
    const axis = (at: number, map: number, room: number) =>
      Math.min(Math.max(0, room - map), Math.max(Math.min(0, room - map), at));
    setPan((p) => {
      const next = {
        x: scrollRoom.w > was.w ? axis(p.x, mapSize.w, scrollRoom.w) : p.x,
        y: scrollRoom.h > was.h ? axis(p.y, mapSize.h, scrollRoom.h) : p.y,
      };
      return next.x === p.x && next.y === p.y ? p : next;
    });
  });
  const scrollBy = (dx: number, dy: number) => {
    // A wheel over a map that has nowhere to scroll leaves the view following the agent.
    const moved = clampPan({ x: pan.x - dx, y: pan.y - dy }, pan);
    if (moved.x === pan.x && moved.y === pan.y) return;
    setManualView(true);
    setPan((p) => {
      const next = clampPan({ x: p.x - dx, y: p.y - dy }, p);
      return next.x === p.x && next.y === p.y ? p : next;
    });
  };
  const handleWheel = (e: WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      setManualView(true);
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      setZoom((z) => Math.round(Math.min(2, Math.max(0.35, z + delta)) * 100) / 100);
      return;
    }
    // Lines (Firefox) and pages count as 16 px and a canvas high.
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scrollRoom.h : 1;
    const [dx, dy] = e.shiftKey && e.deltaX === 0 ? [e.deltaY, 0] : [e.deltaX, e.deltaY];
    scrollBy(dx * unit, dy * unit);
  };
  // A box reached from the keyboard, or one the side panel opened over, is scrolled into the canvas.
  const showBox = (pn: PlacedNode) => {
    if (scrollRoom.w <= 0 || scrollRoom.h <= 0) return;
    const margin = 24;
    const left = pan.x + pn.x * zoom;
    const top = pan.y + pn.y * zoom;
    const right = left + pn.w * zoom;
    const bottom = top + pn.h * zoom;
    const dx = left < 0 ? left - margin : right > scrollRoom.w ? right - scrollRoom.w + margin : 0;
    const dy = top < 0 ? top - margin : bottom > scrollRoom.h ? bottom - scrollRoom.h + margin : 0;
    if (dx !== 0 || dy !== 0) scrollBy(dx, dy);
  };
  // A step of the trail brings its box into view and gives it the focus, which rings it.
  const goToBox = (pn: PlacedNode) => {
    setManualView(true);
    showBox(pn);
    nodeRefs.current.get(pn.node.id)?.focus({ preventScroll: true });
  };
  // The side panel that opens on a box may cover it at the map's right end: the box comes out from
  // under it, and only then does the map move.
  const shownFor = useRef<{ node: string | null; w: number }>({ node: null, w: 0 });
  useLayoutEffect(() => {
    const was = shownFor.current;
    shownFor.current = { node: selected, w: size.vw };
    const chosen = selected ? placedById.get(selected) : undefined;
    if (!manualView || !chosen || (was.node === selected && size.vw >= was.w)) return;
    showBox(chosen);
  });
  // The scroll bars, where the map is larger than the canvas: a thumb as long as the share of the
  // map in view, which drags the map.
  const thumbDrag = useRef<{ axis: "x" | "y"; start: number; orig: number; ratio: number } | null>(
    null,
  );
  const scrollbar = (axis: "x" | "y") => {
    const map = axis === "x" ? mapSize.w : mapSize.h;
    const room = axis === "x" ? scrollRoom.w : scrollRoom.h;
    if (room <= 0 || map <= room + 1 || (axis === "y" && down.fits)) return null;
    // The bar runs 2 px in from the canvas's edges, the horizontal one clear of the vertical.
    const track = room - (axis === "x" ? 16 : 4);
    const thumb = Math.max(24, Math.round((track * room) / map));
    const at = axis === "x" ? pan.x : pan.y;
    const offset = Math.round((-at / (map - room)) * (track - thumb));
    const ratio = (map - room) / Math.max(1, track - thumb);
    return (
      <div className={`lm-scrollbar lm-scrollbar-${axis}`} data-axis={axis} aria-hidden="true">
        <div
          className="lm-scrollbar-thumb"
          style={axis === "x" ? { left: offset, width: thumb } : { top: offset, height: thumb }}
          onPointerDown={(e) => {
            e.stopPropagation();
            e.currentTarget.setPointerCapture?.(e.pointerId);
            thumbDrag.current = {
              axis,
              start: axis === "x" ? e.clientX : e.clientY,
              orig: at,
              ratio,
            };
            setManualView(true);
          }}
          onPointerMove={(e) => {
            const drag = thumbDrag.current;
            if (!drag || drag.axis !== axis) return;
            const moved = (axis === "x" ? e.clientX : e.clientY) - drag.start;
            const next = drag.orig - moved * drag.ratio;
            setPan((p) => clampPan(axis === "x" ? { x: next, y: p.y } : { x: p.x, y: next }, p));
          }}
          onPointerUp={() => {
            thumbDrag.current = null;
          }}
        />
      </div>
    );
  };

  // The map opens where the agent works (P1-16): on its path, else on what an agent edits or
  // reads now, until the person moves the view.
  const focusKey = JSON.stringify(
    pathShown
      ? overlays.path!.nodes
      : [...overlays.editing.map((e) => e.node), ...overlays.reading.map((r) => r.node)],
  );
  // At the cluster level the map opens on the whole project: its entry points and the clusters
  // open in it, where agents work (section 12.8, G8-DESIGN-4 N4-P1-2).
  const overview = useMemo(
    () =>
      graph.level === "cluster"
        ? {
            entries: layout.nodes
              .filter((pn) => isTopEntry(graph, pn.node))
              .map((pn) => pn.node.id),
            open: layout.groups.filter((g) => g.isCluster).map((g) => g.node.id),
          }
        : null,
    [graph, layout],
  );
  useLayoutEffect(() => {
    if (manualView || size.vw <= 0 || size.vh <= 0 || graph.nodes.length === 0) return;
    const focus = JSON.parse(focusKey) as string[];
    const view = firstView(content, { w: size.vw, h: size.vh }, focus, selected, overview);
    const whole = fitDown(layout, fitted.bottom, view.zoom, size.vh);
    const y = whole.fits ? 0 - whole.up : view.y;
    setZoom(view.zoom);
    setPan((p) => (p.x === view.x && p.y === y ? p : { x: view.x, y }));
  }, [
    manualView,
    content,
    layout,
    fitted.bottom,
    size.vw,
    size.vh,
    focusKey,
    graph.nodes.length,
    selected,
    overview,
  ]);

  const primaryTool =
    indexed.pathTool ?? overlays.editing[0]?.tool ?? overlays.reading[0]?.tool ?? "claude-code";
  const aClass = actorClass(primaryTool);

  const impactedSet = useMemo(() => {
    if (!impactActive || !nodeResult?.impact) return null;
    return impactedNodeIds(graph.nodes, nodeResult.impact);
  }, [impactActive, nodeResult?.impact, graph.nodes]);

  const activeNotice = localNotice ?? state.notice ?? null;
  const arrowId = `lm-a-${uid}`;
  const pathArrowId = `lm-ap-${uid}`;
  const hotArrowId = `lm-ah-${uid}`;

  // The tests lane draws no lines (section 12.2, G8-DESIGN-2 N-P2-17: a line from the lane ran
  // across the canvas); its node says what it covers instead.
  const visibleEdges = useMemo(() => layout.edges.filter((pe) => !pe.isTestEdge), [layout.edges]);
  // The agent path where no line joins two of its steps (N3-P2-36).
  const stepLines = useMemo(
    () =>
      toggles.path
        ? pathStepLines(
            layout.nodes,
            indexed.pathOrder,
            (a, b) =>
              visibleEdges.some((pe) =>
                [pe.edge, ...pe.members].some(
                  (e) => (e.from === a && e.to === b) || (e.from === b && e.to === a),
                ),
              ),
            visibleEdges,
            { left: 8, right: layout.width - 8 },
          )
        : [],
    [toggles.path, layout, indexed.pathOrder, visibleEdges],
  );

  // Count how many modules a tests node covers from graph edges.
  const testCoverage = useMemo(() => {
    const counts = new Map<string, Set<string>>();
    for (const e of graph.edges) {
      // The packages the tests import (`Show external`) are not what they cover.
      if (e.from.startsWith("t:") && nodeById.get(e.to)?.level !== "external") {
        const set = counts.get(e.from) ?? new Set<string>();
        set.add(e.to);
        counts.set(e.from, set);
      }
    }
    return counts;
  }, [graph.edges, nodeById]);
  // The selected box, or the box around it, that a tests node covers: `Covers <name>` on it.
  const coveredSelection = (testsId: string): string | null => {
    const covered = testCoverage.get(testsId);
    if (!selected || !covered) return null;
    const seen = new Set<string>();
    for (
      let id: string | null = selected;
      id && !seen.has(id);
      id = nodeById.get(id)?.parent ?? null
    ) {
      seen.add(id);
      if (covered.has(id)) {
        const n = nodeById.get(selected);
        return n ? localizedNodeName(n) : null;
      }
    }
    return null;
  };

  // How many `Other files` boxes the map draws: one is titled `Other files`, several by what tells
  // them apart, their folders (N4-P2-27).
  const otherAlone = layout.nodes.filter((pn) => pn.node.level === "other").length <= 1;

  // Render nodes in `layout.tabOrder` so Tab walks in flow/layer order (P5).
  const orderedNodes = useMemo(
    () =>
      layout.tabOrder.map((id) => placedById.get(id)).filter((x): x is PlacedNode => Boolean(x)),
    [layout.tabOrder, placedById],
  );

  const handleOpenInTab =
    onOpenInTab ??
    (embedded
      ? () =>
          post({
            type: "openTab",
            tab: "map",
            host,
            workspace: workspace.id,
            ...(selected ? { node: selected } : {}),
          })
      : undefined);

  return (
    <div
      className={`lm-root ${aClass}${embedded ? " lm-embedded" : ""}`}
      onKeyDown={handleRootKeyDown}
    >
      {embedded ? null : <HostNotice reach={state.reach} now={state.now} post={post} />}
      <Toolbar
        state={state}
        findInputRef={findInputRef}
        onPost={post}
        onZoomIn={() => {
          setManualView(true);
          setZoom((z) => Math.round(Math.min(2, z + 0.15) * 100) / 100);
        }}
        onZoomOut={() => {
          setManualView(true);
          setZoom((z) => Math.round(Math.max(0.35, z - 0.15) * 100) / 100);
        }}
        onFit={handleFit}
        onOpenInTab={handleOpenInTab}
        onPickMatch={(nodeId) =>
          post({ type: "mapSelect", host, workspace: workspace.id, node: nodeId })
        }
      />

      <div ref={mainRef} className="lm-main">
        <div
          ref={viewportRef}
          className={`lm-viewport${panning ? " lm-panning" : ""}`}
          role="region"
          aria-label={t("map.canvas.aria")}
          data-scroll="both"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onWheel={handleWheel}
        >
          {activeNotice && (
            <div className="lm-notice" role="alert">
              <span className="codicon codicon-warning lm-warn" aria-hidden="true" />
              <span>{tc(activeNotice)}</span>
            </div>
          )}

          {graph.indexing && graph.nodes.length === 0 ? (
            <IndexingStatus done={graph.indexing.done} total={graph.indexing.total} />
          ) : graph.nodes.length === 0 ? (
            <div className="lm-empty">
              <h2>{t("map.empty.title")}</h2>
              <p>{t("map.empty.body")}</p>
              <button
                type="button"
                className="lm-btn"
                onClick={() => post({ type: "mapRefresh", host, workspace: workspace.id })}
              >
                <span className="codicon codicon-refresh" aria-hidden="true" />
                <span>{t("map.empty.action")}</span>
              </button>
            </div>
          ) : (
            <div
              className="lm-stage"
              style={{
                width: layout.width,
                height: fitted.height,
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              }}
            >
              <svg
                className="lm-edges"
                viewBox={`0 0 ${layout.width} ${fitted.height}`}
                width={layout.width}
                height={fitted.height}
                aria-hidden="true"
              >
                <defs>
                  <marker
                    id={arrowId}
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="10"
                    markerHeight="10"
                    orient="auto"
                    markerUnits="userSpaceOnUse"
                  >
                    <path className="lm-arrowhead" d="M0 0L8 4L0 8z" />
                  </marker>
                  <marker
                    id={pathArrowId}
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="12"
                    markerHeight="12"
                    orient="auto"
                    markerUnits="userSpaceOnUse"
                  >
                    <path className="lm-arrowhead-path" d="M0 0L8 4L0 8z" />
                  </marker>
                  <marker
                    id={hotArrowId}
                    viewBox="0 0 8 8"
                    refX="7"
                    refY="4"
                    markerWidth="10"
                    markerHeight="10"
                    orient="auto"
                    markerUnits="userSpaceOnUse"
                  >
                    <path className="lm-arrowhead-hot" d="M0 0L8 4L0 8z" />
                  </marker>
                </defs>
                {visibleEdges.map((pe) => {
                  const key = `${pe.edge.from}->${pe.edge.to}`;
                  // A line stands for the graph edges between its two boxes: it is on the path or
                  // hot when one of them is.
                  const onPath =
                    toggles.path &&
                    (indexed.pathEdges.has(key) ||
                      pe.members.some((m) => indexed.pathEdges.has(`${m.from}->${m.to}`)));
                  const isHot =
                    selected !== null &&
                    (pe.edge.from === selected ||
                      pe.edge.to === selected ||
                      pe.members.some((m) => m.from === selected || m.to === selected));
                  const dimmed =
                    impactedSet !== null &&
                    !(impactedSet.has(pe.edge.from) && impactedSet.has(pe.edge.to)) &&
                    !pe.members.some((m) => impactedSet.has(m.from) && impactedSet.has(m.to));
                  const cls = ["lm-edge"];
                  if (onPath) cls.push("lm-edge-path");
                  else if (isHot) cls.push("lm-edge-hot");
                  if (pe.faint) cls.push("lm-edge-faint");
                  if (pe.cycle) cls.push("lm-edge-cycle");
                  if (dimmed) cls.push("lm-edge-dim");
                  const marker = onPath ? pathArrowId : isHot ? hotArrowId : arrowId;
                  return (
                    <path
                      key={key}
                      className={cls.join(" ")}
                      d={pe.d}
                      style={
                        graph.level === "cluster" && pe.edge.count > 1
                          ? {
                              strokeWidth: Math.min(4.2, 1.5 + Math.log10(pe.edge.count + 1) * 1.1),
                            }
                          : undefined
                      }
                      markerEnd={`url(#${marker})`}
                    >
                      {pe.cycle && <title>{t("map.node.cycleTooltip")}</title>}
                    </path>
                  );
                })}
                {stepLines.map((line) => (
                  <path
                    key={`step:${line.from}->${line.to}`}
                    className="lm-edge lm-edge-path lm-edge-step"
                    data-step={`${line.from}->${line.to}`}
                    d={line.d}
                    markerEnd={`url(#${pathArrowId})`}
                  />
                ))}
              </svg>

              {layout.unreachedY !== null && (
                <div className="lm-unreached-bar" style={{ top: layout.unreachedY }}>
                  {t(
                    layout.nodes.some((n) => n.unreached && n.node.maybeReached)
                      ? "map.node.unreachedMaybe"
                      : graph.unplacedEntries?.length
                        ? "map.node.unreachedFound"
                        : "map.node.unreached",
                  )}
                </div>
              )}

              {fitted.groups.map((grp) => {
                const meta =
                  grp.node.modules > 0
                    ? t("map.node.groupMeta", {
                        modules: t("map.node.modules", { count: grp.node.modules }),
                        files: t("map.node.files", { count: grp.node.files }),
                      })
                    : t("map.node.files", { count: grp.node.files });
                // The smaller folders have no path: named as the map names them, in the person's
                // language (`scripts`, `작은 폴더 3개`), not by the host's English name (K4-4).
                const path = grp.node.path || localizedNodeName(grp.node);
                // A path too long for its box is shortened in the middle; the tooltip has it whole.
                const shown = groupLabelPath(path, meta, grp.w);
                return (
                  <div
                    key={grp.node.id}
                    className={`lm-group${grp.isCluster ? " lm-group-open" : ""}`}
                    style={{ left: grp.x, top: grp.y, width: grp.w, height: grp.h }}
                    data-group={grp.node.id}
                  >
                    <button
                      type="button"
                      className="lm-group-label"
                      onFocus={() => (focusedBox.current = grp.node.id)}
                      onBlur={focusLeft}
                      onClick={() => requestClose(grp.node.id)}
                      title={
                        shown === path
                          ? t("map.panel.collapse")
                          : `${path} · ${meta}\n${t("map.panel.collapse")}`
                      }
                    >
                      <span
                        className={`codicon ${grp.isCluster ? "codicon-layers" : "codicon-folder"}`}
                        aria-hidden="true"
                      />
                      <span>{shown}</span>
                      <span className="lm-muted">· {meta}</span>
                    </button>
                    {grp.openedNote && <span className="lm-group-note">{tc(grp.openedNote)}</span>}
                  </div>
                );
              })}

              {orderedNodes.map((pn) => {
                const n = pn.node;
                const edit = indexed.editing.get(n.id);
                const read = indexed.reading.get(n.id);
                const check = toggles.checks ? indexed.checks.get(n.id) : undefined;
                const tests = n.level === "tests" && n.tests ? testsBox(n, indexed.tests) : null;
                const testsStale =
                  tests !== null && tests.since !== null && toggles.checks
                    ? staleSince(tests.since)
                    : null;
                const dec = toggles.decisions ? indexed.decisions.get(n.id) : undefined;
                const changed = indexed.changed.get(n.id);
                const hasNew = changed?.code === "map.changed.new";
                const runs = indexed.runs.get(n.id) ?? [];
                const desktop = indexed.desktop.get(n.id) ?? [];
                const hasApproval = indexed.approvals.has(n.id);
                const steps = toggles.path ? indexed.pathSteps.get(n.id) : undefined;
                const isSelected = selected === n.id;
                const isImpacted = impactedSet?.has(n.id) ?? false;
                const isDimmed = impactedSet !== null && !isImpacted;
                const topEntry = isTopEntry(graph, n);
                // The line that says what changed gives way to what is happening at the box; a new
                // file is then named beside the file count (`2 files · new`, map-modules-*.png). A
                // check has a line of its own under it (VERDICT-6 A7: a box said `Tests pass` and not
                // what had changed).
                const saysChange =
                  !edit &&
                  !read &&
                  runs.length === 0 &&
                  n.level !== "tests" &&
                  n.level !== "other" &&
                  n.level !== "external" &&
                  !topEntry &&
                  n.id !== "c:~smaller/";
                const nodeTool =
                  edit?.tool ?? read?.tool ?? runs[0]?.tool ?? desktop[0] ?? primaryTool;

                const classes = ["lm-node", actorClass(nodeTool)];
                if (n.entry) classes.push("lm-node-entry");
                if (edit) classes.push("lm-node-editing");
                else if (read) classes.push("lm-node-reading");
                if (check?.state === "failed") classes.push("lm-node-failed");
                if (isSelected) classes.push("lm-node-selected");
                if (isImpacted) classes.push("lm-node-impacted");
                if (isDimmed) classes.push("lm-node-dim");
                if (n.id === "c:~smaller/") classes.push("lm-node-more");

                const ariaParts: string[] = [t("map.node.files", { count: n.files })];
                if (n.entry) ariaParts.push(t("map.node.entry"));
                if (edit) ariaParts.push(t("map.legend.editing"));
                else if (read) ariaParts.push(t("map.legend.reading"));
                if (hasNew) ariaParts.push(t("map.node.new"));
                if (check) ariaParts.push(tc(check.text));
                if (tests && toggles.checks) ariaParts.push(...testsWords(tests));
                if (dec?.assumptions)
                  ariaParts.push(t("map.node.assumptions", { count: dec.assumptions }));
                if (dec?.decided) ariaParts.push(t("map.node.decisions", { count: dec.decided }));
                if (hasApproval) ariaParts.push(t("map.node.approval"));

                // An entry file shows its path (shortened in the middle to fit, P1-16); the whole
                // path is its tooltip and its accessible name.
                const fullName = n.level === "file" && n.entry ? n.path : localizedNodeName(n);
                const ariaLabel = t("map.node.aria", {
                  name: fullName,
                  kind: localizedKind(n.level),
                  meta: ariaParts.join(", "),
                });

                const covered = testCoverage.get(n.id)?.size ?? 0;
                // What stands at the right end of the name.
                const right = topEntry ? null : n.entry ? (
                  <span className="lm-chip">{t("map.node.entry")}</span>
                ) : n.files > 0 && n.level !== "file" ? (
                  t("map.node.files", { count: n.files })
                ) : null;

                return (
                  <div key={n.id}>
                    <button
                      ref={(el) => {
                        if (el) nodeRefs.current.set(n.id, el);
                        else nodeRefs.current.delete(n.id);
                      }}
                      type="button"
                      className={classes.join(" ")}
                      style={{ left: pn.x, top: pn.y, width: pn.w, minHeight: pn.h }}
                      aria-label={ariaLabel}
                      title={fullName}
                      aria-pressed={isSelected}
                      aria-expanded={n.openable ? n.open : undefined}
                      data-node={n.id}
                      data-layer={pn.layer}
                      onFocus={() => boxFocused(pn)}
                      onBlur={focusLeft}
                      onClick={() => {
                        // With the keyboard too: the panel that opens moves no box.
                        setManualView(true);
                        post({ type: "mapSelect", host, workspace: workspace.id, node: n.id });
                      }}
                      onDoubleClick={() => {
                        if (n.openable) requestOpen(n);
                        else if (n.level === "file") {
                          post({
                            type: "openFile",
                            host,
                            workspace: workspace.id,
                            tree: "",
                            path: n.path,
                          });
                        }
                      }}
                      onKeyDown={(e) => handleNodeKeyDown(e, n)}
                    >
                      <span className="lm-node-name">
                        <span className={`codicon ${nodeIconClass(n.level)}`} aria-hidden="true" />
                        <span className="lm-node-title">
                          {pn.label ??
                            (n.level === "other"
                              ? otherTitle(n, otherAlone, OTHER_FOLDER_CHARS)
                              : fullName)}
                        </span>
                        <span className="lm-node-right">
                          {right}
                          {/* `2 files · new`: a box with a file an edit created, while its status
                              line says what happens now. The separator is a text, as the count is:
                              CSS counts elements only, and wrote "2 filesnew". */}
                          {hasNew && !saysChange && !topEntry && (
                            <>
                              {right !== null && " · "}
                              {t("map.node.new")}
                            </>
                          )}
                        </span>
                      </span>

                      {edit && (
                        <span className="lm-node-live" title={edit.path}>
                          <span className="codicon codicon-edit" aria-hidden="true" />
                          <span>
                            {n.level === "file"
                              ? fileLive(edit, "edit")
                              : edit.lines
                                ? t(
                                    edit.lines[0] === edit.lines[1]
                                      ? "flow.overlay.editingLine"
                                      : "flow.overlay.editingLines",
                                    {
                                      tool: localizedTool(edit.tool),
                                      line: edit.lines[0],
                                      from: edit.lines[0],
                                      to: edit.lines[1],
                                      path: touchedName(edit.path, n),
                                    },
                                  )
                                : t("flow.overlay.editing", {
                                    tool: localizedTool(edit.tool),
                                    path: touchedName(edit.path, n),
                                  })}
                          </span>
                        </span>
                      )}

                      {!edit && read && (
                        <span className="lm-node-live" title={read.path}>
                          <span className="codicon codicon-eye" aria-hidden="true" />
                          <span>
                            {n.level === "file"
                              ? fileLive(read, "read")
                              : keepTimesWhole(
                                  t("flow.overlay.reading", {
                                    tool: localizedTool(read.tool),
                                    path: touchedName(read.path, n),
                                    time: read.at,
                                  }),
                                  [read.at],
                                )}
                          </span>
                        </span>
                      )}

                      {runs.map((run) => (
                        <span
                          key={`${run.run}:${run.tool}`}
                          className={`lm-node-status lm-node-run ${actorClass(run.tool)}`}
                        >
                          <span className="lm-mark" aria-hidden="true">
                            {actorLetter(run.tool)}
                          </span>
                          {/* The node in the person's language, as its title names it. */}
                          <span>{namedText(run.text, graph)}</span>
                        </span>
                      ))}

                      {desktop.map((tool) => (
                        <span key={tool} className={`lm-node-status ${actorClass(tool)}`}>
                          <span className="lm-mark" aria-hidden="true">
                            {actorLetter(tool)}
                          </span>
                          <span>{t("map.node.desktop", { tool: localizedTool(tool) })}</span>
                        </span>
                      ))}

                      {saysChange && (
                        <span className="lm-node-status lm-muted">
                          {changed ? tc(changed) : t(UNCHANGED[state.activity])}
                        </span>
                      )}

                      {check && check.state === "failed" && (
                        <span className="lm-node-status lm-err">
                          <span className="codicon codicon-error" aria-hidden="true" />
                          <span>{tcWhole(check.text)}</span>
                        </span>
                      )}

                      {check && check.state === "stale" && (
                        <span className="lm-node-status lm-muted">{tcWhole(check.text)}</span>
                      )}

                      {tests && (
                        <>
                          {shownTests(tests, 2).map((tr) => (
                            <span key={tr.path} className="lm-node-status">
                              <span
                                className={`codicon ${
                                  tr.result === "passed"
                                    ? "codicon-pass lm-ok"
                                    : tr.result === "failed"
                                      ? "codicon-error lm-err"
                                      : "codicon-circle-outline lm-muted"
                                }`}
                                aria-hidden="true"
                              />
                              <span>
                                {tr.result === "not-run"
                                  ? t("map.node.notRun", { path: shortName(tr.path) })
                                  : shortName(tr.path)}
                              </span>
                            </span>
                          ))}
                          {testsStale ? (
                            <span className="lm-node-status lm-muted">{tcWhole(testsStale)}</span>
                          ) : coveredSelection(n.id) !== null ? (
                            <span className="lm-node-status lm-muted">
                              {t("map.node.coversNode", { name: coveredSelection(n.id)! })}
                            </span>
                          ) : (
                            covered > 0 && (
                              <span className="lm-node-status lm-muted">
                                {t("map.node.covers", { count: covered })}
                              </span>
                            )
                          )}
                        </>
                      )}

                      {n.level === "other" && otherAlone && otherFolder(n) !== "" && (
                        <span className="lm-node-status lm-node-folder" title={otherFolder(n)}>
                          <span className="codicon codicon-folder" aria-hidden="true" />
                          <span>{shortPath(otherFolder(n), OTHER_FOLDER_CHARS)}</span>
                        </span>
                      )}

                      {n.level === "other" && n.face && (
                        <span className="lm-node-status lm-muted">
                          {n.files > 1
                            ? t("map.node.otherMore", {
                                first: shortName(n.face),
                                count: n.files - 1,
                              })
                            : shortName(n.face)}
                        </span>
                      )}

                      {n.level === "cluster" && n.modules > 0 && !edit && !read && (
                        <span className="lm-node-status lm-muted">
                          {t("map.node.modules", { count: n.modules })}
                        </span>
                      )}

                      {n.id === "c:~smaller/" && n.face && n.face !== fullName && (
                        <span className="lm-node-status lm-muted">{n.face}</span>
                      )}

                      {(dec ||
                        check?.state === "passed" ||
                        hasApproval ||
                        runs.length > 0 ||
                        n.unresolved > 0) && (
                        <span className="lm-node-badges">
                          {hasApproval && (
                            <span className="lm-chip lm-chip-warn" title={t("map.node.approval")}>
                              <span className="codicon codicon-shield" aria-hidden="true" />
                            </span>
                          )}
                          {dec && dec.assumptions > 0 && (
                            <span className="lm-chip lm-chip-assumption">
                              <span className="codicon codicon-issues" aria-hidden="true" />
                              <span>{t("map.node.assumptions", { count: dec.assumptions })}</span>
                            </span>
                          )}
                          {dec && dec.decided > 0 && (
                            <span className="lm-chip">
                              <span className="codicon codicon-check" aria-hidden="true" />
                              <span>{t("map.node.decisions", { count: dec.decided })}</span>
                            </span>
                          )}
                          {check?.state === "passed" && (
                            <span className="lm-chip lm-chip-ok">
                              <span className="codicon codicon-pass" aria-hidden="true" />
                              <span>{tcWhole(check.text)}</span>
                            </span>
                          )}
                          {runs.length > 0 && (
                            <span className="lm-chip">{t("map.node.worktree")}</span>
                          )}
                          {n.unresolved > 0 && (
                            <span
                              className="lm-chip lm-chip-warn"
                              title={t("map.node.notDrawnWhy", { count: n.unresolved })}
                            >
                              {t("map.node.notDrawn", { count: n.unresolved })}
                            </span>
                          )}
                        </span>
                      )}
                    </button>

                    {steps && steps.length > 0 && (
                      <span
                        className="lm-pstep"
                        style={{ left: pn.x - 8, top: pn.y - 8 }}
                        aria-hidden="true"
                      >
                        {steps.join(", ")}
                      </span>
                    )}
                  </div>
                );
              })}

              {/* A count where an arrow stands for more than one import: a 1 on every arrow said
                  nothing its line does not (G8-DESIGN-3 N-P2-20). */}
              {graph.level === "cluster" &&
                visibleEdges
                  .filter((pe) => !pe.faint && pe.edge.count > 1)
                  .map((pe) => (
                    <span
                      key={`lbl:${pe.edge.from}->${pe.edge.to}`}
                      className="lm-elabel"
                      style={{ left: Math.round(pe.labelX), top: Math.round(pe.labelY) }}
                    >
                      {pe.edge.count}
                    </span>
                  ))}
            </div>
          )}

          {graph.nodes.length > 0 && scrollbar("y")}
          {graph.nodes.length > 0 && scrollbar("x")}

          {/* What this map does not show, one line each. */}
          <div className="lm-notices">
            {graph.totalSources !== undefined && (
              <div className="lm-excluded">
                <span className="codicon codicon-info" aria-hidden="true" />
                <span>{t("map.truncated.50000", { count: graph.totalSources })}</span>
              </div>
            )}

            <UnplacedEntries graph={graph} />

            {graph.excluded.files > 0 && (
              <div className="lm-excluded">
                <span className="codicon codicon-info" aria-hidden="true" />
                <span>
                  {t("map.excluded", {
                    patterns: excludedSummary(graph.excluded.patterns),
                    count: graph.excluded.files,
                  })}
                </span>
                <button
                  type="button"
                  className={`lm-link${state.linkDown ? " rm-off" : ""}`}
                  disabled={state.linkDown === true}
                  title={mapWritesOff(state).reason}
                  onClick={() => post({ type: "mapEditExclude" })}
                >
                  {t("map.excluded.change")}
                </button>
              </div>
            )}
          </div>
        </div>

        {selected && nodeResult && (
          <SidePanel
            state={state}
            result={nodeResult}
            impactActive={impactActive}
            onToggleImpact={() => setImpactActive((v) => !v)}
            onPost={post}
          />
        )}
      </div>

      {/* The agent's path in a strip of its own under the canvas: over the map it covered boxes and
          their text (G8-DESIGN-7 P1-3). None while no box is drawn (the first reading): its steps
          name boxes. */}
      {pathShown && overlays.path && (
        <div className="lm-path-strip">
          <div className={`lm-path-box ${actorClass(overlays.path.tool)}`}>
            <span className="lm-mark" aria-hidden="true">
              {actorLetter(overlays.path.tool)}
            </span>
            <span className="lm-small">
              {t("map.path.label", {
                tool: localizedTool(overlays.path.tool),
                episode: overlays.path.episode,
              })}
            </span>
            {/* The trail folds a stretch the agent walked again and again in a row into one run
                with how many times (G8-DESIGN-5 N5-P2-11): `① core ② report ③ storage ×3, now`,
                not nine numbered steps. */}
            {indexed.pathRuns.map((run, r) => {
              const lastRun = r === indexed.pathRuns.length - 1;
              const steps = run.steps.map((step, s) => {
                const nodeObj = nodeById.get(step.node);
                const name = nodeObj
                  ? localizedNodeName(nodeObj)
                  : shortName(step.node.replace(/^[a-z]:/, ""));
                const isLast = lastRun && run.times === 1 && s === run.steps.length - 1;
                const label = isLast ? t("map.path.now", { name }) : name;
                const key = `${step.node}-${step.number}`;
                const box = placedById.get(step.node);
                // A step whose box the map does not draw (in a closed cluster) leads nowhere.
                if (!box) {
                  return (
                    <span key={key} className="lm-legend-item">
                      <span className="lm-pstep-inline">{step.number}</span>
                      <span>{label}</span>
                    </span>
                  );
                }
                return (
                  <button
                    key={key}
                    type="button"
                    className="lm-link lm-legend-item lm-path-step"
                    title={t("map.path.show", { name })}
                    onClick={() => goToBox(box)}
                  >
                    <span className="lm-pstep-inline">{step.number}</span>
                    <span>{label}</span>
                  </button>
                );
              });
              if (run.times === 1) return steps;
              return (
                <span
                  key={`run-${run.steps[0]!.number}`}
                  className="lm-path-run"
                  data-times={run.times}
                >
                  {steps}
                  <span
                    className="lm-path-times"
                    title={t("map.path.repeated", { count: run.times })}
                  >
                    {lastRun
                      ? t("map.path.timesNow", { count: run.times })
                      : t("map.path.times", { count: run.times })}
                  </span>
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* The legend explains the boxes and lines of a drawn map: while the project is read for the
          first time, or with no file to draw, there is none, and it explained nothing
          (G8-DESIGN-5 N5-P2-27, map-reading-*.png). */}
      {graph.nodes.length > 0 && (
        <footer className="lm-legend" aria-label={t("map.legend.aria")}>
          <span className="lm-legend-item">
            <LegendBox look="editing" />
            <span>{t("map.legend.editing")}</span>
          </span>
          <span className="lm-legend-item">
            <LegendBox look="reading" />
            <span>{t("map.legend.reading")}</span>
          </span>
          <span className="lm-legend-item">
            <span className="lm-lg-line" aria-hidden="true" />
            <span>{t("map.legend.path")}</span>
          </span>
          <span className="lm-legend-item">
            <svg width="24" height="10" aria-hidden="true">
              <path className="lm-edge" d="M1 5H18" />
              <path className="lm-arrowhead" d="M16 1L23 5L16 9z" />
            </svg>
            <span>{t("map.legend.edge")}</span>
          </span>
          <span className="lm-legend-item">
            <LegendBox look="failed" />
            <span>{t("map.legend.failed")}</span>
          </span>
          <span className="lm-legend-item">
            <span className="lm-chip lm-chip-assumption">
              <span className="codicon codicon-issues" aria-hidden="true" />
              <span>{t("map.legend.assumption")}</span>
            </span>
            <span className="lm-chip">
              <span className="codicon codicon-check" aria-hidden="true" />
              <span>{t("map.legend.decision")}</span>
            </span>
          </span>
          <span className="lm-legend-end">{t("map.legend.flow")}</span>
        </footer>
      )}
    </div>
  );
}

/** The standalone `Project Map` editor tab (`lemon.mapPanel`). */
export function MapTabPage(props: PageProps<MapTabState>) {
  return <MapPage {...props} embedded={false} />;
}
