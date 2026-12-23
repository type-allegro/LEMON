// Mini Project Map for the session window (`WHERE IN THE CODE`, docs/extension.md sections 6.4,
// 6.6 and 12.8) and the sidebar `lemon.map` view (section 6.7). Draws the workspace's module level
// with live editing/reading/path/check overlays, hiding node text labels below 200 px width (P6).
import {
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { FlowGraph, FlowNode } from "../../src/shared/flow";
import type { MapOverlays } from "../../src/shared/messages";
import { t, tc } from "../l10n";
import { computeCompactLayout, computeFitLayout, pathStepLines } from "./layout";
import { LegendBox } from "./LegendBox";
import {
  actorClass,
  actorLetter,
  indexOverlays,
  localizedKind,
  newestTouch,
  type TestsBox,
  testsBox,
  testsWords,
} from "./overlays";
import "./map.css";
import "./MiniMap.css";

/** Documented props for the session window (`extension/webview/session/**`) and sidebar view. */
export interface MiniMapProps {
  /** Workspace ID or display name. */
  workspace: string;
  /** Optional VS Code workspace folder path. */
  folder?: string;
  /** Module-level code-flow graph (`SessionWindowState.miniMap.graph`). */
  graph: FlowGraph | null;
  /** Live overlays (`SessionWindowState.miniMap.overlays`). */
  overlays?: MapOverlays | null;
  /** Optional workspace-relative file or module paths to highlight as focused. */
  focusPaths?: readonly string[];
  /** Explicit canvas width in pixels; measured from the container when omitted. */
  width?: number;
  /**
   * The most height the canvas takes, in pixels (default 206, matching the beta mockups): the map
   * spreads its layers over it up to the mockups' spacing and is otherwise as tall as its rows.
   */
  height?: number;
  /**
   * The map stays within `height` (the sidebar view, section 6.7): where its rows need more, up to
   * six layers come closer together (`computeFitLayout`) and a map of more scrolls, instead of
   * growing below the view and pushing the caption out of it (G8-DESIGN-4 N-P2-33). The rail's map
   * grows with its rows.
   */
  fit?: boolean;
  /**
   * With `fit`: how high a map may be that `height` does not hold, where the caption under it takes
   * less than the room kept for it. A map that fits `height` stays as it is when its caption wraps.
   */
  room?: number;
  /** Show the Editing / Reading / Agent path legend beneath the mini map (`session-live-*.png`). */
  showLegend?: boolean;
  /** Optional one-line caption beneath the map (`sidebar-live-*.png`, `start-*.png`). */
  caption?: string | null;
  /** Actor ID for the mark beside `caption` (e.g. `"claude-code"`). */
  captionActor?: string | null;
  /** Called when a node is activated; falls back to `onOpenMap(nodeId)` when omitted. */
  onSelectNode?: (nodeId: string) => void;
  /** Called to open the full Project Map tab (optionally focused on `nodeId`). */
  onOpenMap?: (nodeId?: string) => void;
  /** Optional extra CSS class on the outer wrapper. */
  className?: string;
}

/**
 * An estimate of the width a node needs for its whole label at the mini map's font size (11 px
 * with the editor's 13 px): the padding and border of `.lm-mnode`, a codicon and its gap (every
 * node may show one), the name at 0.72 em a glyph (the semi-bold names measure about 0.68 em in
 * the e2e shots; the rest is room for wider fonts) and the step marker with its border, padding
 * and gap. Too wide costs only space; too narrow cuts the label. The layout makes each node this
 * wide: a layer whose labels do not fit the width in one row wraps onto more rows, and only a name
 * wider than the whole view by itself ends in an ellipsis, the whole name staying in the node's
 * title and accessible name.
 */
export function miniLabelWidth(name: string, steps?: string): number {
  const chrome = 2 * 5 + 2 * 2;
  const icon = 16 + 4;
  // One round marker for each number (`.lm-mstep-n`, MiniMap.css), 2 px apart, as the trail of
  // the tab writes its steps (G8-DESIGN-5 N5-P2-9).
  const numbers = steps ? steps.split(", ").filter(Boolean) : [];
  const marker =
    numbers.length > 0
      ? numbers.reduce((w, s) => w + Math.max(15, Math.ceil(s.length * 6.5) + 8), 0) +
        (numbers.length - 1) * 2 +
        4
      : 0;
  return chrome + icon + Math.ceil(name.length * 11 * 0.72) + marker;
}

/** The width of the scroll bar of a map that scrolls in the sidebar view (`.lm-mini-scroll`). */
const MINI_SCROLLBAR_W = 10;

/**
 * The node the sidebar view scrolls its map to when the map is taller than the view, the one its
 * caption names: what an agent edited last, else what it read last, else the last step of its path.
 */
function agentNode(overlays: MapOverlays | null | undefined): string | null {
  const path = overlays?.path?.nodes ?? [];
  return (
    newestTouch(overlays?.editing)?.node ??
    newestTouch(overlays?.reading)?.node ??
    path[path.length - 1] ??
    null
  );
}

function matchesFocus(node: FlowNode, focusPaths: readonly string[]): boolean {
  if (focusPaths.length === 0) return false;
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  const nPath = norm(node.path);
  return focusPaths.some((raw) => {
    const f = norm(raw);
    if (!f) return false;
    if (f === nPath) return true;
    if (nPath !== "" && f.startsWith(nPath + "/")) return true;
    if (node.tests?.some((tr) => norm(tr.path) === f)) return true;
    return false;
  });
}

/**
 * The tests box's mark (section 12.8): a failed file is an error; the pass mark needs every file
 * passed, and nothing its tests stand on changed since; else the hollow circle of tests that did
 * not run. Nothing without a test file.
 */
function testsMark({ files }: TestsBox): string | null {
  if (files.length === 0) return null;
  if (files.some((file) => file.result === "failed")) return "codicon-error lm-err";
  return files.every((file) => file.result === "passed")
    ? "codicon-pass lm-ok"
    : "codicon-circle-outline lm-muted";
}

export function MiniMap({
  workspace,
  folder,
  graph,
  overlays,
  focusPaths = [],
  width,
  height = 206,
  fit = false,
  room = height,
  showLegend = false,
  caption = null,
  captionActor = null,
  onSelectNode,
  onOpenMap,
  className,
}: MiniMapProps) {
  const uid = useId().replace(/:/g, "");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [measuredW, setMeasuredW] = useState<number>(width ?? 280);

  useEffect(() => {
    if (width !== undefined) {
      setMeasuredW(width);
      return;
    }
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const w = el.clientWidth;
      if (w > 0) setMeasuredW(w);
    };
    update();
    const obs = new ResizeObserver(update);
    obs.observe(el);
    return () => obs.disconnect();
  }, [width]);

  const effectiveWidth = width ?? measuredW;
  const indexed = useMemo(() => indexOverlays(overlays), [overlays]);
  const layout = useMemo(() => {
    if (!graph) return null;
    const label = (n: FlowNode) => miniLabelWidth(n.name, indexed.pathSteps.get(n.id)?.join(", "));
    const whole = computeCompactLayout(graph, effectiveWidth, height, label);
    if (!fit || whole.height <= height) return whole;
    // A map that scrolls leaves its scroll bar room beside it (MiniMap.css).
    return (
      computeFitLayout(graph, effectiveWidth, room, label) ??
      computeCompactLayout(graph, effectiveWidth - MINI_SCROLLBAR_W, height, label)
    );
  }, [graph, effectiveWidth, height, room, indexed, fit]);

  const focusId = agentNode(overlays);
  const primaryTool =
    indexed.pathTool ??
    overlays?.editing[0]?.tool ??
    overlays?.reading[0]?.tool ??
    captionActor ??
    "claude-code";
  const aClass = actorClass(primaryTool);

  // While the host reads the project for the first time the graph has `indexing` (section 12.5).
  const reading = graph !== null && graph.indexing !== null;
  const readingLine = (
    <p className="lm-muted lm-small lm-mini-reading" role="status">
      <span className="codicon codicon-loading codicon-modifier-spin" aria-hidden="true" />
      <span>{t("map.mini.reading")}</span>
    </p>
  );

  if (!graph || !layout || layout.nodes.length === 0) {
    // Why there is no map, said as it is (G8-DESIGN-3 N-P2-10): no folder, a folder whose map has
    // not come, a project being read, or a folder with no source file the map draws (also a
    // checkout on desktop, whose map comes from desktop, section 15.4).
    const why = !graph ? (workspace ? "notLoaded" : "noFolder") : reading ? "reading" : "noSource";
    return (
      <div
        ref={containerRef}
        className={`lm-mini-wrap ${aClass}${className ? ` ${className}` : ""}`}
        data-workspace={workspace}
        data-folder={folder ?? ""}
        data-empty={why}
      >
        {why === "reading" ? (
          readingLine
        ) : (
          <p className="lm-muted lm-small">
            {why === "noFolder"
              ? t("map.view.empty")
              : why === "notLoaded"
                ? t("map.mini.notLoaded")
                : t("map.mini.noSource")}
          </p>
        )}
      </div>
    );
  }

  // A map taller than its room (fit) keeps its size and scrolls within that height, so its names
  // stay as legible as everywhere else: drawn smaller to fit, its labels came down to 7 px
  // (G8-DESIGN-5 N5-P2-9). It opens on the box where the agent works.
  const scrolls = fit && layout.height > room;

  const arrowId = `lm-m-${uid}`;
  const pathArrowId = `lm-mp-${uid}`;
  const handleNodeClick = (nodeId: string) => {
    if (onSelectNode) onSelectNode(nodeId);
    else if (onOpenMap) onOpenMap(nodeId);
  };

  return (
    <div
      ref={containerRef}
      className={`lm-mini-wrap ${aClass}${className ? ` ${className}` : ""}`}
      data-workspace={workspace}
      data-folder={folder ?? ""}
      data-hide-labels={layout.hideLabels ? "true" : "false"}
    >
      <MiniScroll
        scrolls={scrolls}
        height={room}
        content={layout.height}
        boxes={layout.nodes}
        target={layout.nodes.find((p) => p.node.id === focusId) ?? null}
        scrollRef={scrollRef}
      >
        <div
          className="lm-mini"
          role="group"
          aria-label={t("map.view.aria")}
          style={{ width: layout.width, height: layout.height }}
        >
          <svg
            className="lm-edges"
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            width={layout.width}
            height={layout.height}
            aria-hidden="true"
          >
            <defs>
              <marker
                id={arrowId}
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="7"
                markerHeight="7"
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
                markerWidth="8"
                markerHeight="8"
                orient="auto"
                markerUnits="userSpaceOnUse"
              >
                <path className="lm-arrowhead-path" d="M0 0L8 4L0 8z" />
              </marker>
            </defs>
            {layout.edges.map((pe) => {
              const onPath = indexed.pathEdges.has(`${pe.edge.from}->${pe.edge.to}`);
              return (
                <path
                  key={`${pe.edge.from}->${pe.edge.to}`}
                  data-edge={`${pe.edge.from}->${pe.edge.to}`}
                  className={onPath ? "lm-edge lm-edge-path" : "lm-edge"}
                  d={pe.d}
                  markerEnd={`url(#${onPath ? pathArrowId : arrowId})`}
                />
              );
            })}
            {pathStepLines(
              layout.nodes,
              indexed.pathOrder,
              (a, b) =>
                layout.edges.some(
                  (pe) =>
                    (pe.edge.from === a && pe.edge.to === b) ||
                    (pe.edge.from === b && pe.edge.to === a),
                ),
              layout.edges,
              { left: 2, right: layout.width - 2 },
            ).map((line) => (
              <path
                key={`step:${line.from}->${line.to}`}
                className="lm-edge lm-edge-path lm-edge-step"
                data-step={`${line.from}->${line.to}`}
                d={line.d}
                markerEnd={`url(#${pathArrowId})`}
              />
            ))}
          </svg>

          {layout.nodes.map((pn) => {
            const n = pn.node;
            const edit = indexed.editing.get(n.id);
            const read = indexed.reading.get(n.id);
            const check = indexed.checks.get(n.id);
            const tests = n.level === "tests" ? testsBox(n, indexed.tests) : null;
            const mark = tests && testsMark(tests);
            const focused = matchesFocus(n, focusPaths);
            const nodeTool = edit?.tool ?? read?.tool ?? primaryTool;
            const classes = ["lm-mnode", actorClass(nodeTool)];
            if (n.entry) classes.push("lm-mnode-entry");
            if (edit) classes.push("lm-mnode-editing");
            else if (read) classes.push("lm-mnode-reading");
            else if (check?.state === "failed") classes.push("lm-mnode-failed");
            if (n.level === "tests") classes.push("lm-mnode-lane");
            if (focused) classes.push("lm-mnode-focus");
            if (layout.hideLabels) classes.push("lm-mnode-nolabel");

            const statusParts: string[] = [t("map.node.files", { count: n.files })];
            if (edit) statusParts.push(t("map.legend.editing"));
            else if (read) statusParts.push(t("map.legend.reading"));
            if (check) statusParts.push(tc(check.text));
            if (tests) statusParts.push(...testsWords(tests));
            // The agent path, numbered as the trail of the tab numbers it (section 12.7): `2, 5` on a
            // node it came back to later, one number on each node of a stretch it repeated.
            const numbers = indexed.pathSteps.get(n.id) ?? [];
            const steps = numbers.length > 0 ? numbers.join(", ") : undefined;
            if (steps) statusParts.push(`${t("map.legend.path")} ${steps}`);
            const label = t("map.node.aria", {
              name: n.name,
              kind: localizedKind(n.level),
              meta: statusParts.join(", "),
            });

            return (
              <button
                key={n.id}
                type="button"
                className={classes.join(" ")}
                style={{ left: pn.x, top: pn.y, width: pn.w, height: pn.h }}
                aria-label={label}
                title={label}
                data-node={n.id}
                onClick={() => handleNodeClick(n.id)}
              >
                {edit && <span className="codicon codicon-edit" aria-hidden="true" />}
                {!edit && read && <span className="codicon codicon-eye" aria-hidden="true" />}
                {!edit && !read && !tests && check?.state === "failed" && (
                  <span className="codicon codicon-error lm-err" aria-hidden="true" />
                )}
                {!edit && !read && mark && (
                  <span className={`codicon ${mark}`} aria-hidden="true" />
                )}
                {!layout.hideLabels && <span className="lm-node-title">{n.name}</span>}
                {steps && (
                  <span className="lm-mstep" aria-hidden="true" data-steps={steps}>
                    {layout.hideLabels
                      ? null
                      : numbers.map((s) => (
                          <span key={s} className="lm-mstep-n">
                            {s}
                          </span>
                        ))}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </MiniScroll>

      {/* A map drawn while the project is still read is not the whole map yet (N3-P2-20). */}
      {reading && readingLine}

      {showLegend && (
        <div className="lm-mini-key">
          <span className="lm-mini-key-item">
            <LegendBox look="editing" />
            {t("map.legend.editingShort")}
          </span>
          <span className="lm-mini-key-item">
            <LegendBox look="reading" />
            {t("map.legend.reading")}
          </span>
          <span className="lm-mini-key-item">
            <span className="lm-lg-line" aria-hidden="true" />
            {t("map.legend.path")}
          </span>
        </div>
      )}

      {caption && (
        <p className="lm-mini-cap" title={caption}>
          {captionActor && (
            <span className={`lm-mark ${actorClass(captionActor)}`} aria-hidden="true">
              {actorLetter(captionActor)}
            </span>
          )}
          <span>{caption}</span>
        </p>
      )}
    </div>
  );
}

interface Span {
  y: number;
  h: number;
}

/** What the map keeps free over a row it is scrolled to, as over its first one. */
const MINI_ROW_PAD = 4;

/**
 * How far down the map may be scrolled so that no box is cut at its top, the least first: a little
 * over each box, or right under the boxes that end there (a tests chip stands beside two rows).
 */
function rowEdges(boxes: readonly Span[]): number[] {
  const edges = boxes.map((box) => {
    const above = boxes.filter((b) => b.y < box.y).map((b) => b.y + b.h);
    return { at: Math.max(0, box.y - MINI_ROW_PAD, ...above), box };
  });
  return [...new Set(edges.filter((e) => e.at <= e.box.y).map((e) => e.at))].sort((a, b) => a - b);
}

/**
 * How far the map of `height` is scrolled from `from` to show the box from `top` to `bottom` whole:
 * not at all while it is in view, else by as little as brings it there with one of `edges` on top.
 */
function scrollTo(
  edges: readonly number[],
  [top, bottom]: readonly [number, number],
  height: number,
  from: number,
): number {
  const shows = (at: number) => top >= at && bottom <= at + height;
  if (shows(from)) return from;
  const nearest = (a: number, b: number) => Math.abs(a - from) - Math.abs(b - from);
  return edges.filter(shows).sort(nearest)[0] ?? Math.max(0, top - MINI_ROW_PAD);
}

/**
 * The sidebar view's map where it is taller than the view (`scrolls`): a box `height` tall that
 * scrolls `content` px of map, with `target` in view and whole rows from its top edge (a first row
 * cut through, G8-MAPFIX-1 round 2); else the map as it is. Under the map is the room that brings
 * a row to the top edge at the end of the scroll bar too.
 */
function MiniScroll({
  scrolls,
  height,
  content,
  boxes,
  target,
  scrollRef,
  children,
}: {
  scrolls: boolean;
  height: number;
  content: number;
  boxes: readonly Span[];
  target: Span | null;
  scrollRef: { current: HTMLDivElement | null };
  children: ReactNode;
}) {
  // By what they are, not by the lists that hold them: a message that moves neither the box nor the
  // rows leaves the map where a person scrolled it.
  const edges = scrolls ? rowEdges(boxes) : [];
  const rows = edges.join(" ");
  const top = target ? target.y : null;
  const bottom = target ? target.y + target.h : null;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!scrolls || !el || top === null || bottom === null) return;
    const to = scrollTo(rows.split(" ").map(Number), [top, bottom], height, el.scrollTop);
    if (to !== el.scrollTop) el.scrollTop = to;
  }, [scrolls, height, rows, top, bottom, scrollRef]);
  if (!scrolls) return <>{children}</>;
  const end = edges.find((at) => at + height >= content);
  return (
    <div className="lm-mini-scroll" ref={scrollRef} style={{ height }} data-scroll>
      {children}
      <div style={{ height: end === undefined ? 0 : end + height - content }} />
    </div>
  );
}
