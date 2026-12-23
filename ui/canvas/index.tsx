import {
  forwardRef,
  useContext,
  useImperativeHandle,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import {
  Background,
  BaseEdge,
  EdgeLabelRenderer,
  ReactFlow,
  ViewportPortal,
  getBezierPath,
  getViewportForBounds,
  type Connection,
  type Edge,
  type EdgeMouseHandler,
  type EdgeProps,
  type IsValidConnection,
  type NodeMouseHandler,
  type OnConnect,
  type OnConnectEnd,
  type OnInit,
  type OnNodeDrag,
  type ReactFlowInstance,
  type Viewport,
} from "@xyflow/react";
import { Unplug } from "lucide-react";
import { freshId, type CanvasController, type CanvasProps, type Position } from "../contract";
import { cardData, connectionIssue, indexBlueprint, sameCardData, selectNode } from "./model";
import { align, cardNode, cardStyle, wholePositions, type CardNode, type Guide } from "./geometry";
import { Card, DetailContext, EditContext, HitContext } from "./cards";
import {
  PortHits,
  nearestPort,
  overlap,
  portCells,
  portPoints,
  portRadius,
  reach,
  separation,
} from "./hits";
import "@xyflow/react/dist/base.css";
import "./canvas.css";
export { Thumbnail } from "./Thumbnail";

function Cable(props: EdgeProps) {
  const [path, x, y] = getBezierPath(props);
  const edit = useContext(EditContext)!;
  return (
    <>
      <BaseEdge path={path} interactionWidth={18} />
      {props.selected && (
        <EdgeLabelRenderer>
          <button
            className="bc-disconnect nodrag nopan"
            type="button"
            aria-label="Disconnect"
            title="Disconnect (Delete)"
            style={{ transform: `translate(-50%,-50%) translate(${x}px,${y}px)` }}
            onClick={() => edit({ op: "disconnect", id: props.id })}
          >
            <Unplug size={14} />
          </button>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
const nodeTypes = { card: Card };
const edgeTypes = { cable: Cable };
const minZoom = 0.01;
// Controls that take a pointer press. The canvas must not steal their focus.
const form = "input,select,textarea,button,[contenteditable]:not([contenteditable=false])";
// Elements where typing makes text. Keys there belong to the element, never to a shortcut.
const typing =
  "input:not([type=button],[type=checkbox],[type=radio],[type=submit],[type=reset]),select,textarea,[contenteditable]:not([contenteditable=false])";
// Projects with at most this many ports have their hit cells placed in the same turn as the change.
const instantPorts = 600;
// Projects with at most this many cards draw the selected card above the others (canvas.css).
const lifted = 200;
const detailAt = (zoom: number) => (zoom < 0.32 ? "tiny" : zoom < 0.62 ? "small" : "full");

/** Whether two lists of cards have every port at the same place. */
function sameSpots(a: readonly CardNode[], b: readonly CardNode[]) {
  return (
    a.length === b.length &&
    a.every((card, i) => {
      const other = b[i]!;
      if (card === other) return true;
      if (card.id !== other.id) return false;
      if (card.position.x !== other.position.x || card.position.y !== other.position.y)
        return false;
      const x = card.handles ?? [];
      const y = other.handles ?? [];
      return (
        x.length === y.length &&
        x.every((h, k) => h.id === y[k]!.id && h.x === y[k]!.x && h.y === y[k]!.y)
      );
    })
  );
}

function fitted(nodes: CardNode[], root: HTMLDivElement) {
  const { clientWidth: w, clientHeight: h } = root;
  if (!nodes.length) return { x: w / 2, y: h / 2, zoom: 1 };
  const x = Math.min(...nodes.map((n) => n.position.x));
  const y = Math.min(...nodes.map((n) => n.position.y));
  const width = Math.max(...nodes.map((n) => n.position.x + n.width!)) - x;
  const height = Math.max(...nodes.map((n) => n.position.y + n.height!)) - y;
  return getViewportForBounds({ x, y, width, height }, w, h, minZoom, 1, "24px");
}

// React Flow compares its handler props by identity. A handler that is new on every render makes it
// write to its store once per handler and renders every card wrapper again. A stable function that
// calls the latest closure keeps both away from a plain selection.
function useStable<A extends unknown[], R>(fn: (...args: A) => R) {
  const latest = useRef(fn);
  latest.current = fn;
  return useCallback((...args: A) => latest.current(...args), []);
}

type Motion = { revision: number; positions: Map<string, Position>; guides: Guide[] };

const ProjectCanvas = forwardRef<CanvasController, CanvasProps>(function ProjectCanvas(
  {
    blueprint: b,
    evaluation,
    selected,
    compact,
    onSelect,
    onEdit,
    onIssue,
    onZoom,
    onInspect,
    onAdd,
  },
  ref,
) {
  // The host app passes a new onEdit on every render. Cards read it from a context, so the
  // context must hold one function that never changes, or every card renders on every selection.
  const latestEdit = useRef(onEdit);
  latestEdit.current = onEdit;
  const edit = useCallback<CanvasProps["onEdit"]>((change) => latestEdit.current(change), []);
  const root = useRef<HTMLDivElement>(null);
  const flow = useRef<ReactFlowInstance<CardNode>>(null);
  const zoom = useRef<number>(undefined);
  const [initial, setInitial] = useState<Viewport>();
  const [detail, setDetail] = useState<ReturnType<typeof detailAt>>("full");
  const [motion, setMotion] = useState<Motion>();
  const [wire, setWire] = useState<string>();
  const primary = selected.at(-1) ?? "";
  const index = useMemo(() => indexBlueprint(b), [b]);
  // A new focus rebuilds the data of every card, but only the cards of the old and the new
  // focused resolver differ. Keeping the other card objects makes a selection cost what it changes.
  const shown = useRef(new Map<string, CardNode>());
  const cards = useMemo(() => {
    const before = shown.current;
    const next = new Map<string, CardNode>();
    const list = cardData(b, index, evaluation, primary, compact).map((data) => {
      const old = before.get(data.feature.id);
      const card = old && sameCardData(old.data, data) ? old : cardNode(data);
      next.set(card.id, card);
      return card;
    });
    shown.current = next;
    return list;
  }, [b, index, evaluation, primary, compact]);
  const selection = useMemo(() => new Set(selected), [selected]);
  const drag = motion?.revision === b.revision ? motion : undefined;
  if (motion && !drag) setMotion(undefined);
  // Every port answers to a disc whose screen radius has a floor (see hits.ts). Sizing the discs and
  // cutting those of close ports apart needs the zoom and the positions. It runs when the zoom or a
  // position has been still for a moment, never on a selection and never during a wheel zoom or a
  // drag, where it would be out of date a frame later anyway. The work is outside React: it writes
  // two style variables on each port, a few hundred per frame (see PortHits).
  const hits = useMemo(() => new PortHits(), []);
  const placed = useRef<{ cards: CardNode[]; drag?: Motion; radius: number }>(undefined);
  const placing = useRef<number>(undefined);
  const sizePorts = useStable(() => {
    const radius = portRadius(zoom.current ?? 1);
    hits.resize(radius * 2);
    return radius;
  });
  const placePorts = useStable(() => {
    placing.current = undefined;
    if (zoom.current === undefined) return;
    const radius = sizePorts();
    placedZoom.current = zoom.current;
    const last = placed.current;
    // A selection makes a new list of cards that are mostly the same, and a card that changes
    // (its title, say) keeps its ports: only a card that moved or has other ports counts.
    if (last && last.drag === drag && last.radius === radius && sameSpots(last.cards, cards))
      return;
    placed.current = { cards, drag, radius };
    const gap = separation / zoom.current;
    hits.replace(
      portCells(portPoints(cards, drag?.positions), radius, gap, overlap / zoom.current),
    );
  });
  // A jump of the zoom after a quiet moment (a key, Fit, the zoom buttons) is placed at once, so the
  // discs are right when the view stops. The small steps of a wheel zoom and the moves of a drag
  // are placed when they pause.
  const lastChange = useRef(0);
  const placedZoom = useRef(1);
  const schedulePorts = useStable((immediately: boolean) => {
    // A project of a few hundred ports is placed at once, whatever changed: it costs less than a
    // millisecond, and a pointer that lands right after a zoom, a move or a new card finds the
    // right cells. Only a larger one waits for the view to be still.
    if (cards.reduce((n, card) => n + (card.handles?.length ?? 0), 0) <= instantPorts) {
      clearTimeout(placing.current);
      return placePorts();
    }
    const now = performance.now();
    const quiet = now - lastChange.current > 250;
    lastChange.current = now;
    clearTimeout(placing.current);
    const jump = Math.abs(Math.log((zoom.current ?? 1) / placedZoom.current)) > 0.07;
    if (immediately && quiet && jump) placePorts();
    else placing.current = window.setTimeout(placePorts, 120);
  });
  useLayoutEffect(() => {
    schedulePorts(false);
  }, [cards, drag, schedulePorts]);
  useLayoutEffect(
    () => () => {
      clearTimeout(placing.current);
      hits.dispose();
    },
    [hits],
  );

  const nodes = useMemo(
    () =>
      cards.map((card) => {
        const position = drag?.positions.get(card.id);
        const selected = selection.has(card.id);
        return selected || position
          ? {
              ...card,
              selected,
              ...(position && { position, style: cardStyle(position) }),
            }
          : card;
      }),
    [cards, selection, drag],
  );
  const selectedWire = !selected.length && b.edges.some((e) => e.id === wire) ? wire : undefined;
  const edges = useMemo(
    () =>
      b.edges.map((e): Edge => ({
        type: "cable",
        id: e.id,
        source: e.from,
        target: e.to,
        sourceHandle: e.out,
        targetHandle: e.inlet,
        selected: e.id === selectedWire,
        className: `bc-${e.out}`,
        ariaLabel: `${index.nodes.get(e.from)?.title} ${e.out} to ${index.nodes.get(e.to)?.title} ${e.inlet}`,
      })),
    [b.edges, index, selectedWire],
  );

  // Measure only until first shown. Edits and panel resizes must not reset the user's viewport.
  useLayoutEffect(() => {
    const el = root.current;
    if (initial || !el) return;
    function measure() {
      if (!el?.clientWidth || !el.clientHeight) return;
      const view = fitted(nodes, el);
      setInitial(view);
      setDetail(detailAt(view.zoom));
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [initial, nodes]);

  function viewportChanged(view: Viewport) {
    if (view.zoom === zoom.current) return;
    const first = zoom.current === undefined;
    zoom.current = view.zoom;
    // The first zoom is the one the view starts with: the discs are right from the first frame.
    if (first) {
      sizePorts();
      placedZoom.current = view.zoom;
    }
    schedulePorts(!first);
    setDetail(detailAt(view.zoom));
    onZoom(view.zoom);
  }

  function fit() {
    if (root.current) void flow.current?.setViewport(fitted(nodes, root.current));
  }
  function zoomBy(factor: number) {
    const instance = flow.current;
    if (instance && factor > 0) void instance.zoomTo(instance.getZoom() * factor);
  }
  useImperativeHandle(ref, () => ({
    fit,
    zoomBy,
    reveal(id) {
      const instance = flow.current;
      const node = instance?.getNode(id);
      if (!node || !instance) return;
      void instance.setCenter(
        node.position.x + (node.width ?? 0) / 2,
        node.position.y + (node.height ?? 0) / 2,
        { zoom: Math.max(1, instance.getZoom()) },
      );
    },
    center() {
      const rect = root.current?.getBoundingClientRect();
      if (!rect || !flow.current) return { x: 0, y: 0 };
      return flow.current.screenToFlowPosition({
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
      });
    },
  }));

  function select(ids: string[]) {
    setWire(undefined);
    onSelect(ids);
  }
  function selectWire(id: string) {
    setWire(id);
    onSelect([]);
  }
  // Capture the press position before the first mousemove, even for a single-event drag.
  const pressed = useRef<CardNode>(null);
  function move(stop: boolean): OnNodeDrag<CardNode> {
    return (event, anchor, moving) => {
      const scale = flow.current?.getZoom() ?? 1;
      if (pressed.current) {
        const { x, y } = pressed.current.position;
        if (stop || Math.hypot(anchor.position.x - x, anchor.position.y - y) * scale <= 2) return;
        pressed.current = null;
        const group = new Set(moving.map((n) => n.id));
        const ids = selected.filter((id) => group.has(id) && id !== anchor.id);
        if (primary !== anchor.id || ids.length + 1 !== selected.length)
          select([...ids, anchor.id]);
      }
      const threshold = event.altKey ? 0 : 4 / scale;
      const aligned = align(cards, anchor, moving, threshold);
      const { guides } = aligned;
      // The host stores whole numbers. The last frame shows the same numbers it will send.
      const positions = stop ? wholePositions(aligned.positions) : aligned.positions;
      // Keep the final coordinates visible while waiting for the host revision.
      setMotion({
        revision: b.revision,
        positions: new Map(positions.map((p) => [p.id, p])),
        guides: stop ? [] : guides,
      });
      if (
        stop &&
        positions.some((p) => {
          const before = index.nodes.get(p.id);
          return before && (p.x !== before.x || p.y !== before.y);
        })
      )
        onEdit({ op: "move", positions });
    };
  }

  function connect(c: Connection) {
    const issue = connectionIssue(index, c);
    if (issue) return onIssue(issue);
    onEdit({
      op: "connect",
      edge: {
        id: freshId("edge"),
        from: c.source,
        to: c.target,
        out: c.sourceHandle!,
        inlet: c.targetHandle!,
      },
    });
  }
  /**
   * The port a cable that is let go at `at` (screen pixels) should end on, when React Flow found
   * none: the nearest port of the other kind within the reach of the pointer that the cable can be
   * connected to. React Flow answers with the port under the pointer, which is the nearest port of
   * any kind, and refuses the cable when that port does not match, even if a free one is as close.
   */
  function matchNear(
    at: { x: number; y: number },
    from: NonNullable<Parameters<OnConnectEnd>[1]["fromHandle"]>,
  ) {
    const wanted = from.type === "source" ? "target" : "source";
    const ports = [...(root.current?.querySelectorAll<HTMLElement>(".react-flow__handle") ?? [])];
    const connection = (el: HTMLElement): Connection => {
      const node = el.dataset.nodeid ?? "";
      const id = el.dataset.handleid ?? null;
      return from.type === "source"
        ? { source: from.nodeId, sourceHandle: from.id ?? null, target: node, targetHandle: id }
        : { source: node, sourceHandle: id, target: from.nodeId, targetHandle: from.id ?? null };
    };
    const found = nearestPort(
      ports.map((el) => {
        const box = el.getBoundingClientRect();
        return { el, x: box.x + box.width / 2, y: box.y + box.height / 2 };
      }),
      at,
      reach,
      ({ el }) => el.classList.contains(wanted) && !connectionIssue(index, connection(el)),
    );
    return found && connection(found.el);
  }
  const endConnection: OnConnectEnd = (event, state) => {
    if (state.isValid) return;
    if (state.fromHandle) {
      const touch = "changedTouches" in event ? event.changedTouches[0] : event;
      const near = touch && matchNear({ x: touch.clientX, y: touch.clientY }, state.fromHandle);
      if (near) return connect(near);
    }
    const a = state.fromHandle,
      b = state.toHandle;
    if (!a || !b) return onIssue("Drop the cable on a matching port.");
    if (a.type === b.type)
      return onIssue("Connect an output on the right to an input on the left.");
    const [out, input] = a.type === "source" ? [a, b] : [b, a];
    const issue = connectionIssue(index, {
      source: out.nodeId,
      sourceHandle: out.id ?? null,
      target: input.nodeId,
      targetHandle: input.id ?? null,
    });
    if (issue) onIssue(issue);
  };

  const dragStart = useStable<Parameters<OnNodeDrag<CardNode>>, void>((_, node) => {
    pressed.current = node;
  });
  const dragging = useStable<Parameters<OnNodeDrag<CardNode>>, void>((...args) =>
    move(false)(...args),
  );
  const dragStop = useStable<Parameters<OnNodeDrag<CardNode>>, void>((...args) =>
    move(true)(...args),
  );
  // A press on a port that goes nowhere is a click on its card. At a small zoom the discs of the
  // ports cover most of a card, and the card must still be selectable there.
  const nodeClick = useStable<Parameters<NodeMouseHandler<CardNode>>, void>((e, node) => {
    if (!(e.target as Element).closest(".nodrag:not(.react-flow__handle)"))
      select(selectNode(selected, node.id, e.shiftKey));
  });
  const nodeDoubleClick = useStable<Parameters<NodeMouseHandler<CardNode>>, void>((e, node) => {
    if (!(e.target as Element).closest(".nodrag")) onInspect(node.id);
  });
  const paneClick = useStable<[], void>(() => select([]));
  const doubleClick = useStable<[MouseEvent<Element>], void>((e) => {
    if ((e.target as Element).classList.contains("react-flow__pane") && flow.current)
      onAdd(flow.current.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  });
  const edgeClick = useStable<Parameters<EdgeMouseHandler>, void>((_, edge) => selectWire(edge.id));
  const valid = useStable<Parameters<IsValidConnection>, boolean>(
    (c) => !connectionIssue(index, c as Connection),
  );
  const onConnect = useStable<Parameters<OnConnect>, void>(connect);
  const onConnectEnd = useStable<Parameters<OnConnectEnd>, void>(endConnection);
  const init = useStable<Parameters<OnInit<CardNode>>, void>((instance) => {
    flow.current = instance;
    viewportChanged(instance.getViewport());
  });
  const viewport = useStable<[Viewport], void>(viewportChanged);

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const instance = flow.current;
    const target = event.target;
    if (
      !instance ||
      !(target instanceof Element) ||
      target.closest(typing) ||
      // A focused button or checkbox keeps Enter and Space. Other keys still reach the canvas.
      (target.closest(form) && (event.key === "Enter" || event.key === " ")) ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.defaultPrevented
    )
      return;
    const id = target.closest(".react-flow__node")?.getAttribute("data-id");
    const edge = target.closest(".react-flow__edge")?.getAttribute("data-id");
    const view = instance.getViewport();
    const { x, y } = view;
    const step = event.shiftKey ? 120 : 40;
    switch (event.key) {
      case "ArrowLeft":
        void instance.setViewport({ ...view, x: x + step });
        break;
      case "ArrowRight":
        void instance.setViewport({ ...view, x: x - step });
        break;
      case "ArrowUp":
        void instance.setViewport({ ...view, y: y + step });
        break;
      case "ArrowDown":
        void instance.setViewport({ ...view, y: y - step });
        break;
      case "+":
      case "=":
        zoomBy(1.2);
        break;
      case "-":
        zoomBy(1 / 1.2);
        break;
      case "0":
      case "Home":
        fit();
        break;
      case "c":
      case "C": {
        const ids = selected.filter((id) => index.nodes.has(id));
        if (!ids.length) return;
        // One press always makes progress: a mixed selection folds, a fully folded one unfolds.
        const folded = ids.some((id) => !index.nodes.get(id)!.folded);
        if (!event.repeat) onEdit({ op: "fold", ids, folded });
        break;
      }
      case "Escape":
        select([]);
        break;
      case "Delete":
      case "Backspace":
        if (!selectedWire) return;
        if (!event.repeat) onEdit({ op: "disconnect", id: selectedWire });
        setWire(undefined);
        break;
      case "Enter":
      case " ":
        if (id) {
          select(selectNode(selected, id, event.shiftKey));
          if (event.key === "Enter") onInspect(id);
        } else if (edge) selectWire(edge);
        else return;
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div
      ref={root}
      className={cards.length <= lifted ? "blueprint-canvas bc-lift" : "blueprint-canvas"}
      role="group"
      aria-label="Blueprint canvas"
      tabIndex={0}
      onKeyDownCapture={keyDown}
      onPointerDownCapture={(e) => {
        if (e.target instanceof Element && !e.target.closest(form))
          root.current?.focus({ preventScroll: true });
      }}
    >
      <EditContext.Provider value={edit}>
        <HitContext.Provider value={hits}>
          <DetailContext.Provider value={detail}>
            {initial && (
              <ReactFlow<CardNode>
                aria-label="Blueprint"
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                defaultViewport={initial}
                minZoom={minZoom}
                maxZoom={3}
                onInit={init}
                onViewportChange={viewport}
                onlyRenderVisibleElements={nodes.length >= 75}
                deleteKeyCode={null}
                selectionKeyCode={null}
                multiSelectionKeyCode="Shift"
                panActivationKeyCode={null}
                zoomOnDoubleClick={false}
                disableKeyboardA11y
                // The attribution is a link that the app must not follow (it blocks navigation), so
                // it would be a Tab stop that does nothing. @xyflow/react is MIT licensed.
                proOptions={{ hideAttribution: true }}
                elementsSelectable={false}
                selectNodesOnDrag={false}
                nodeDragThreshold={0}
                nodeClickDistance={2}
                onNodeDragStart={dragStart}
                onNodeDrag={dragging}
                onNodeDragStop={dragStop}
                onNodeClick={nodeClick}
                onNodeDoubleClick={nodeDoubleClick}
                onPaneClick={paneClick}
                onDoubleClick={doubleClick}
                edgesReconnectable={false}
                onEdgeClick={edgeClick}
                connectionRadius={20}
                connectOnClick={false}
                isValidConnection={valid}
                onConnect={onConnect}
                onConnectEnd={onConnectEnd}
              >
                {detail !== "tiny" && <Background gap={20} size={1.75} color="var(--bc-grid)" />}
                {!!drag?.guides.length && (
                  <ViewportPortal>
                    {drag.guides.map((g) => (
                      <div
                        key={g.axis}
                        className="bc-guide"
                        style={
                          g.axis === "x"
                            ? { left: g.at, top: g.start, height: g.end - g.start, width: 1 }
                            : { top: g.at, left: g.start, width: g.end - g.start, height: 1 }
                        }
                      />
                    ))}
                  </ViewportPortal>
                )}
              </ReactFlow>
            )}
          </DetailContext.Provider>
        </HitContext.Provider>
      </EditContext.Provider>
    </div>
  );
});

export const BlueprintCanvas = forwardRef<CanvasController, CanvasProps>(
  function BlueprintCanvas(props, ref) {
    return <ProjectCanvas key={props.blueprint.id} {...props} ref={ref} />;
  },
);
