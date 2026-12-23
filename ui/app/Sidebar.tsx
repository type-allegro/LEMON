import { memo, useCallback, useRef } from "react";
import type { PointerEvent, KeyboardEvent } from "react";
import {
  Box,
  CardSim,
  ChevronDown,
  Image,
  FlaskConical,
  Layers2,
  Plus,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import type { NodeKind } from "../contract";
import { useApp, useAppStore } from "./context";
import { useOwner } from "./hosts/name";
import { CommandButton } from "./TitleBar";
import { SearchView } from "./search/Search";
import { leftWidthRange, openAssumptions } from "./store";

const icons: Record<NodeKind, typeof Box> = {
  source: CardSim,
  resolver: Layers2,
  gallery: Image,
  check: FlaskConical,
  feature: Box,
};

/** One node of the Nodes list. It renders again only when its own text or its mark changes. */
const NodeRow = memo(function NodeRow({
  id,
  title,
  kind,
  current,
  onReveal,
}: {
  id: string;
  title: string;
  kind: NodeKind;
  current: boolean;
  onReveal: (id: string) => void;
}) {
  const Icon = icons[kind];
  return (
    <li>
      <button
        type="button"
        className="side-row"
        aria-current={current ? "true" : undefined}
        title={`${title} (${kind})`}
        onClick={() => onReveal(id)}
      >
        <Icon size={13} aria-hidden />
        <span className="clip">{title}</span>
      </button>
    </li>
  );
});

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: React.ReactNode;
}) {
  return (
    <section className="side-section">
      <h2>
        <ChevronDown size={12} aria-hidden />
        <span className="clip">{title}</span>
        {count !== undefined && <span className="count">{count}</span>}
      </h2>
      {children}
    </section>
  );
}

/** Left sidebar: the host's projects, the open project's nodes and its open assumptions. */
export function Sidebar() {
  const store = useAppStore();
  const projects = useApp((s) => s.projects);
  const connection = useApp((s) => s.connection.status);
  const blueprint = useApp((s) => s.project?.blueprint);
  // Only the last selected node marks a row. The rows take it as a boolean, so one selection
  // renders two rows and not all of them.
  const current = useApp((s) => s.selection.at(-1));
  const reveal = useCallback((id: string) => store.getState().reveal(id), [store]);
  const width = useApp((s) => s.layout.leftWidth);
  const view = useApp((s) => s.layout.leftView);
  const owner = useOwner();
  const assumptions = blueprint ? openAssumptions(blueprint) : [];
  const nodes = blueprint?.nodes ?? [];

  return (
    <>
      <aside
        className="sidebar"
        style={{ width }}
        aria-label={view === "search" ? "Search" : "Project"}
      >
        {view === "search" && <SearchView />}
        {view === "project" && (
          <Section title="Projects">
            <div className="side-actions">
              {/* The same command as the menu item and Ctrl+N, so all three are off together. */}
              <CommandButton id="file.new" icon={<Plus size={14} aria-hidden />} />
              <button
                type="button"
                className="icon-button"
                aria-label="Refresh projects"
                title={connection === "ready" ? "Refresh projects" : "Reconnect to the host"}
                onClick={() => {
                  const app = store.getState();
                  void (connection === "ready" ? app.refreshProjects() : app.connect());
                }}
              >
                <RefreshCw size={13} aria-hidden />
              </button>
            </div>
            {owner && (
              <p className="side-host" title={`${owner.label} (${owner.fingerprint})`}>
                <span className="clip">{owner.label}</span>
              </p>
            )}
            <ul className="side-list" aria-label="Projects">
              {projects.length === 0 && (
                <li className="muted side-note">No projects on this host.</li>
              )}
              {projects.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="side-row"
                    aria-current={p.id === blueprint?.id ? "true" : undefined}
                    disabled={!!p.problem}
                    title={p.problem ?? p.name}
                    onClick={() => void store.getState().openProject(p.id)}
                  >
                    {p.problem ? (
                      <TriangleAlert size={13} aria-hidden />
                    ) : (
                      <span className="dot" aria-hidden />
                    )}
                    <span className="clip">{p.name}</span>
                    {p.problem && <span className="visually-hidden">Damaged: {p.problem}</span>}
                  </button>
                </li>
              ))}
            </ul>
          </Section>
        )}
        {view === "project" && blueprint && (
          <Section title="Nodes" count={nodes.length}>
            <ul className="side-list" aria-label="Nodes">
              {nodes.map((n) => (
                <NodeRow
                  key={n.id}
                  id={n.id}
                  title={n.title}
                  kind={n.kind}
                  current={current === n.id}
                  onReveal={reveal}
                />
              ))}
            </ul>
          </Section>
        )}
        {view === "project" && blueprint && (
          <Section title="Open assumptions" count={assumptions.length}>
            <ul className="side-list" aria-label="Open assumptions">
              {assumptions.length === 0 && <li className="muted side-note">None.</li>}
              {assumptions.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    className="side-row"
                    title={`${r.field}: ${r.value}. ${r.reason}`}
                    onClick={() => store.getState().inspect(r.node)}
                  >
                    <span className="mark-assumption" aria-hidden>
                      ?
                    </span>
                    <span className="clip">{r.field}</span>
                    <span className="muted clip value-hint">{r.value}</span>
                  </button>
                </li>
              ))}
            </ul>
          </Section>
        )}
      </aside>
      <Resizer />
    </>
  );
}

/** A thin drag handle and keyboard-operable separator between the sidebar and the canvas. */
function Resizer() {
  const store = useAppStore();
  const width = useApp((s) => s.layout.leftWidth);
  const origin = useRef<{ x: number; width: number } | null>(null);
  function down(e: PointerEvent<HTMLDivElement>) {
    origin.current = { x: e.clientX, width };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (origin.current)
      store.getState().setLeftWidth(origin.current.width + e.clientX - origin.current.x);
  }
  function key(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.shiftKey ? 40 : 10;
    if (e.key === "ArrowLeft") store.getState().setLeftWidth(width - step);
    else if (e.key === "ArrowRight") store.getState().setLeftWidth(width + step);
    else return;
    e.preventDefault();
  }
  return (
    <div
      className="resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuemin={leftWidthRange.min}
      aria-valuemax={leftWidthRange.max}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={() => (origin.current = null)}
      onPointerCancel={() => (origin.current = null)}
      onKeyDown={key}
    />
  );
}
