// Development harness for the canvas. Product code must never import this file.
// It plays the part of the application shell: it holds a blueprint, applies the edits the
// canvas emits the way the host would, and exposes what happened on window.__canvas so a
// browser script can assert on it.
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  active,
  freshId,
  type Blueprint,
  type CanvasController,
  type Edit,
  type Evaluation,
} from "../../contract";
import "../../theme.css";
import frameLab from "../../fixtures/frame-lab.json";
import inventory from "../../fixtures/inventory.json";
import blank from "../../fixtures/blank.json";
import { BlueprintCanvas } from "../index";
import { generate } from "./generate";

type Project = { blueprint: Blueprint; evaluation: Evaluation; focus: string };

function fromFixture(f: { blueprint: unknown; evaluation: unknown }): Project {
  const blueprint = structuredClone(f.blueprint) as Blueprint;
  return {
    blueprint,
    evaluation: f.evaluation as Evaluation,
    focus: blueprint.nodes.find((n) => n.kind === "resolver")?.id ?? "",
  };
}

function open(name: string): Project {
  if (name === "frame-lab") return fromFixture(frameLab);
  if (name === "inventory") return fromFixture(inventory);
  if (name === "blank") return fromFixture(blank);
  const size = /^generated-(\d+)$/.exec(name);
  if (size) return generate(Number(size[1]));
  throw new Error("Unknown fixture " + name);
}

// What the host does with an edit, reduced to what the canvas can emit.
function apply(b: Blueprint, edit: Edit): Blueprint {
  const next = { ...b, revision: b.revision + 1 };
  switch (edit.op) {
    case "move":
      next.nodes = b.nodes.map((n) => ({ ...n, ...edit.positions.find((p) => p.id === n.id) }));
      break;
    case "fold":
      next.nodes = b.nodes.map((n) =>
        edit.ids.includes(n.id) ? { ...n, folded: edit.folded } : n,
      );
      break;
    case "connect":
      next.edges = [...b.edges, edit.edge];
      break;
    case "disconnect":
      next.edges = b.edges.filter((e) => e.id !== edit.id);
      break;
    case "setValue": {
      const before = active(b.records).find((r) => r.node === edit.node && r.field === edit.field);
      next.records = [
        ...b.records,
        {
          id: freshId("record"),
          node: edit.node,
          field: edit.field,
          value: edit.value,
          kind: edit.kind,
          origin: "direct",
          reason: edit.reason,
          supersedes: before?.id ?? null,
        },
      ];
      break;
    }
    default:
      return b;
  }
  return next;
}

export interface Harness {
  edits: Edit[];
  issues: string[];
  events: ({ kind: "inspect"; id: string } | { kind: "add"; x: number; y: number })[];
  zooms: number[];
  blueprint(): Blueprint;
  selected(): string[];
  zoom(): number;
  controller(): CanvasController | null;
  /** Open a fixture on a fresh canvas and forget every recorded event. */
  load(name: string, options?: { selected?: string[]; compact?: boolean }): void;
  /** Change the blueprint behind the canvas's back, as an arrangement step for a test. */
  mutate(change: (b: Blueprint) => Blueprint): void;
  select(ids: string[]): void;
  setCompact(compact: boolean): void;
}
declare global {
  interface Window {
    __canvas: Harness;
  }
}

function App() {
  const initial = new URLSearchParams(location.search).get("fixture") ?? "frame-lab";
  const [mount, setMount] = useState(0);
  const [project, setProject] = useState(() => open(initial));
  const [blueprint, setBlueprint] = useState(project.blueprint);
  const [selected, setSelected] = useState<string[]>(project.focus ? [project.focus] : []);
  const [compact, setCompact] = useState(true);
  const [zoom, setZoom] = useState(1);
  const controller = useRef<CanvasController>(null);
  const log = useRef({
    edits: [] as Edit[],
    issues: [] as string[],
    events: [] as Harness["events"],
    zooms: [] as number[],
  });
  const latest = useRef({ blueprint, selected, zoom });
  latest.current = { blueprint, selected, zoom };

  useEffect(() => {
    window.__canvas = {
      ...log.current,
      blueprint: () => latest.current.blueprint,
      selected: () => latest.current.selected,
      zoom: () => latest.current.zoom,
      controller: () => controller.current,
      load(name, options = {}) {
        const next = open(name);
        for (const list of [
          log.current.edits,
          log.current.issues,
          log.current.events,
          log.current.zooms,
        ])
          list.length = 0;
        setProject(next);
        setBlueprint(next.blueprint);
        setSelected(options.selected ?? (next.focus ? [next.focus] : []));
        setCompact(options.compact ?? true);
        setMount((m) => m + 1);
      },
      mutate: (change) => setBlueprint((b) => ({ ...change(b), revision: b.revision + 1 })),
      select: setSelected,
      setCompact,
    };
  }, []);

  return (
    <div style={{ width: "100%", height: "100%" }}>
      <BlueprintCanvas
        key={mount}
        ref={controller}
        blueprint={blueprint}
        evaluation={project.evaluation}
        selected={selected}
        compact={compact}
        onSelect={setSelected}
        onEdit={(edit) => {
          log.current.edits.push(edit);
          setBlueprint((b) => apply(b, edit));
        }}
        onIssue={(message) => log.current.issues.push(message)}
        onZoom={(z) => {
          // The canvas reports its first viewport once the flow is initialised. Two frames
          // later the cards are painted and the page counts as interactive.
          if (log.current.zooms.push(z) === 1)
            requestAnimationFrame(() =>
              requestAnimationFrame(() => performance.mark("canvas:interactive")),
            );
          setZoom(z);
        }}
        onInspect={(id) => log.current.events.push({ kind: "inspect", id })}
        onAdd={(p) => log.current.events.push({ kind: "add", x: p.x, y: p.y })}
      />
    </div>
  );
}

performance.mark("canvas:mount");
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
