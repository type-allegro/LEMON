import { useCallback, useEffect, useRef, type KeyboardEvent } from "react";
import {
  FolderOpen,
  Lock,
  LoaderCircle,
  Maximize,
  Plus,
  Search,
  SquareSplitHorizontal,
  X,
  ZoomIn,
  ZoomOut,
  Play,
  Files,
  TriangleAlert,
  CircleCheck,
  CircleX,
  Lightbulb,
  History,
  CirclePlay,
} from "lucide-react";
import { BlueprintCanvas } from "../canvas";
import type { CanvasController } from "../contract";
import { CodeView } from "./code/CodeView";
import { Divider } from "./code/Divider";
import { codeFiles } from "./code/files";
import { CommandButton, TitleBar } from "./TitleBar";
import { Sidebar } from "./Sidebar";
import { Dialogs } from "./Dialogs";
import { useApp, useAppStore, useCommands, useEnabled } from "./context";
import { extensions } from "./extensions";
import { handleKey, showChord } from "./keys";
import { ReasonButton } from "./reason";
import { panelsIn } from "./panels";
import { bottomHeightRange, counts, openAssumptions, type TabRegion } from "./store";

function EmptyState() {
  return (
    <div className="empty-state">
      <p>No project is open.</p>
      <div className="button-group">
        <CommandButton
          id="file.new"
          className="button primary"
          icon={<Plus size={14} aria-hidden />}
          text="New Project"
        />
        <CommandButton
          id="file.open"
          className="button"
          icon={<FolderOpen size={14} aria-hidden />}
          text="Open Project"
        />
      </div>
    </div>
  );
}

function Canvas() {
  const store = useAppStore();
  const project = useApp((s) => s.project)!;
  const selection = useApp((s) => s.selection);
  const compact = useApp((s) => s.layout.density === "compact");
  const attach = useCallback(
    (c: CanvasController | null) => store.getState().setCanvas(c),
    [store],
  );
  useEffect(() => () => store.getState().setCanvas(null), [store]);
  return (
    <BlueprintCanvas
      ref={attach}
      blueprint={project.blueprint}
      evaluation={project.evaluation}
      selected={selection}
      compact={compact}
      onSelect={(ids) => store.getState().select(ids)}
      onEdit={(edit) => void store.getState().edit(edit)}
      onIssue={(message) => store.getState().notify("warn", message)}
      onZoom={(zoom) => store.getState().setZoom(zoom)}
      onInspect={(id) => store.getState().inspect(id)}
      onAdd={(at) => store.getState().openDialog({ kind: "addNode", nodeKind: "source", at })}
    />
  );
}

function Toolbar() {
  const store = useAppStore();
  const name = useApp((s) => s.project?.blueprint.name);
  const zoom = useApp((s) => s.layout.zoom);
  const split = useApp((s) => s.layout.split);
  return (
    <div className="toolbar" role="toolbar" aria-label="Blueprint">
      <span className="crumbs clip" title={name}>
        {name && (
          <>
            <span className="clip">{name}</span>
            <span aria-hidden className="sep">
              ›
            </span>
          </>
        )}
        <span>Blueprint</span>
      </span>
      <div className="spacer" />
      <ReasonButton
        type="button"
        className="button flat"
        aria-label="Add"
        title="Add a node"
        reason={name ? null : "Open a project first."}
        onClick={() =>
          store.getState().openDialog({ kind: "addNode", nodeKind: "source", at: null })
        }
      >
        <Plus size={14} aria-hidden />
        <span className="label">Add</span>
      </ReasonButton>
      <CommandButton id="view.zoomOut" icon={<ZoomOut size={14} aria-hidden />} />
      <output className="zoom" aria-label="Zoom">
        {Math.round(zoom * 100)}%
      </output>
      <CommandButton id="view.zoomIn" icon={<ZoomIn size={14} aria-hidden />} />
      <CommandButton id="view.fit" icon={<Maximize size={14} aria-hidden />} />
      <CommandButton
        id="view.split"
        icon={<SquareSplitHorizontal size={14} aria-hidden />}
        pressed={split}
      />
      <CommandButton
        id="run.tests"
        className="button flat"
        icon={<Play size={13} aria-hidden />}
        text="Run Tests"
      />
    </div>
  );
}

/** The separator on the top edge of the bottom panel. It can be dragged or moved with the arrow keys. */
function HeightResizer() {
  const store = useAppStore();
  const height = useApp((s) => s.layout.bottomHeight);
  const origin = useRef<{ y: number; height: number } | null>(null);
  // At most 70 percent of the body, which is the height of the center column.
  const limit = (node: HTMLElement | null) => {
    const body = node?.parentElement?.clientHeight;
    return body ? Math.max(bottomHeightRange.min, Math.floor(body * 0.7)) : bottomHeightRange.max;
  };
  const set = (node: HTMLElement | null, value: number) =>
    store.getState().setBottomHeight(Math.min(limit(node), value));
  return (
    <div
      className="resizer-y"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize bottom panel"
      aria-valuemin={bottomHeightRange.min}
      aria-valuenow={height}
      tabIndex={0}
      onPointerDown={(e) => {
        origin.current = { y: e.clientY, height };
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => {
        // The panel is below the divider, so dragging up makes it taller.
        if (origin.current)
          set(e.currentTarget, origin.current.height - (e.clientY - origin.current.y));
      }}
      onPointerUp={() => (origin.current = null)}
      onPointerCancel={() => (origin.current = null)}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 40 : 10;
        if (e.key === "ArrowUp") set(e.currentTarget, height + step);
        else if (e.key === "ArrowDown") set(e.currentTarget, height - step);
        else return;
        e.preventDefault();
      }}
    />
  );
}

/** The center tab strip: the Blueprint tab, then the two read-only tabs for the generated code. */
function CenterTabs({ full, open }: { full: boolean; open: boolean }) {
  const store = useAppStore();
  const file = useApp((s) => s.layout.codeFile);
  const ids = ["blueprint", ...codeFiles.map((f) => f.id)];
  const current = full ? file : "blueprint";

  function arrows(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const list = open ? ids : ids.slice(0, 1);
    const at = list.indexOf(current);
    const next = list[(at + (e.key === "ArrowRight" ? 1 : -1) + list.length) % list.length]!;
    choose(next);
    requestAnimationFrame(() => document.getElementById("center-tab-" + next)?.focus());
  }
  function choose(id: string) {
    if (id === "blueprint") store.getState().setCenter("blueprint");
    else store.getState().showCode(id as "blueprint" | "regression");
  }
  return (
    <div className="tabstrip" role="tablist" aria-label="Editors" onKeyDown={arrows}>
      <button
        id="center-tab-blueprint"
        type="button"
        role="tab"
        className="tab"
        aria-selected={!full}
        tabIndex={!full ? 0 : -1}
        onClick={() => choose("blueprint")}
      >
        Blueprint
      </button>
      {open &&
        codeFiles.map((f) => (
          <button
            key={f.id}
            id={"center-tab-" + f.id}
            type="button"
            role="tab"
            className="tab mono"
            aria-selected={full && file === f.id}
            tabIndex={full && file === f.id ? 0 : -1}
            title={f.name + " (read only)"}
            onClick={() => choose(f.id)}
          >
            <Lock size={11} aria-hidden />
            <span className="clip">{f.name}</span>
          </button>
        ))}
    </div>
  );
}

/** A right or bottom panel: a tab strip over the active panel of the registry. */
function TabPanel({ region }: { region: TabRegion }) {
  const store = useAppStore();
  const list = panelsIn(region);
  const app = useApp((s) => s);
  const activeId = region === "right" ? app.layout.rightTab : app.layout.bottomTab;
  const current = list.find((p) => p.id === activeId) ?? list[0];
  if (!current) return null;
  const Body = current.component;

  function arrows(e: KeyboardEvent<HTMLDivElement>) {
    const at = list.findIndex((p) => p.id === current!.id);
    const next =
      e.key === "ArrowRight"
        ? at + 1
        : e.key === "ArrowLeft"
          ? at - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? list.length - 1
              : null;
    if (next === null) return;
    e.preventDefault();
    const target = list[(next + list.length) % list.length]!;
    store.getState().showPanel(region, target.id);
    requestAnimationFrame(() => document.getElementById(`tab-${target.id}`)?.focus());
  }

  return (
    <section
      className={"panel panel-" + region}
      aria-label={region === "right" ? "Side panel" : "Bottom panel"}
      style={region === "bottom" ? { height: app.layout.bottomHeight } : undefined}
    >
      <div className="panel-head">
        <div className="tabs" role="tablist" onKeyDown={arrows}>
          {list.map((p) => {
            const count = p.count?.(app);
            return (
              <button
                key={p.id}
                id={`tab-${p.id}`}
                type="button"
                role="tab"
                className="tab"
                aria-selected={p.id === current.id}
                aria-controls={`panel-${p.id}`}
                tabIndex={p.id === current.id ? 0 : -1}
                title={p.title}
                onClick={() => store.getState().showPanel(region, p.id)}
              >
                <span className="clip">{p.title}</span>
                {count !== null && count !== undefined && <span className="count">{count}</span>}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label={region === "right" ? "Hide right panel" : "Hide bottom panel"}
          title={
            region === "right" ? "Hide right panel (Ctrl+Alt+B)" : "Hide bottom panel (Ctrl+J)"
          }
          onClick={() => store.getState().toggle(region)}
        >
          <X size={14} aria-hidden />
        </button>
      </div>
      <div
        className="panel-body"
        role="tabpanel"
        id={`panel-${current.id}`}
        aria-labelledby={`tab-${current.id}`}
      >
        <Body />
      </div>
    </section>
  );
}

/** Where the app is connected: which kind of host, the start of its identity, and the state. */
function HostText() {
  const connection = useApp((s) => s.connection);
  const state =
    connection.status === "ready"
      ? { icon: <CircleCheck size={12} aria-hidden className="ok" />, word: "Connected" }
      : connection.status === "connecting"
        ? { icon: <LoaderCircle size={12} aria-hidden />, word: "Connecting" }
        : { icon: <CircleX size={12} aria-hidden className="bad" />, word: "Disconnected" };
  return (
    <>
      {connection.status === "ready" && (
        <span>{connection.info.remote ? "Remote host" : "This computer"}</span>
      )}
      <span title={connection.status === "error" ? connection.message : undefined}>
        {state.icon} {state.word}
      </span>
    </>
  );
}

function StatusBar() {
  const store = useAppStore();
  const project = useApp((s) => s.project);
  const sandbox = useApp((s) => s.env.info.osSandbox);
  const hostShown = useApp((s) => s.hostShown);
  const summary = project ? counts(project.evaluation) : null;
  const assumptions = project ? openAssumptions(project.blueprint).length : null;
  return (
    <footer className="statusbar">
      {summary && (
        <>
          <span role="group" aria-label={`Failed checks: ${summary.failed}`} title="Failed checks">
            <CircleX size={12} aria-hidden /> {summary.failed} failed
          </span>
          <span role="group" aria-label={`Passed checks: ${summary.passed}`} title="Passed checks">
            <CircleCheck size={12} aria-hidden /> {summary.passed} passed
          </span>
          <span
            role="group"
            aria-label={`Open assumptions: ${assumptions}`}
            title="Open assumptions"
          >
            <Lightbulb size={12} aria-hidden /> {assumptions}{" "}
            {assumptions === 1 ? "assumption" : "assumptions"}
          </span>
        </>
      )}
      <div className="spacer" />
      {extensions.flatMap((e) => (e.status ?? []).map((Item, i) => <Item key={e.id + ":" + i} />))}
      {!sandbox && (
        <button
          type="button"
          className="warning"
          title="The operating system refused the Chromium sandbox. See Help."
          onClick={() => store.getState().openDialog({ kind: "help" })}
        >
          <TriangleAlert size={12} aria-hidden /> OS sandbox off
        </button>
      )}
      {!hostShown && <HostText />}
      {project && <span>Blueprint</span>}
    </footer>
  );
}

function Notices() {
  const store = useAppStore();
  const notices = useApp((s) => s.notices);
  if (!notices.length) return null;
  return (
    <div className="notices">
      {notices.map((n) => (
        <div
          key={n.id}
          className={"notice notice-" + n.level}
          role={n.level === "error" ? "alert" : "status"}
        >
          <span>{n.text}</span>
          <button
            type="button"
            className="icon-button"
            aria-label="Dismiss"
            onClick={() => store.getState().dismissNotice(n.id)}
          >
            <X size={13} aria-hidden />
          </button>
        </div>
      ))}
    </div>
  );
}

/** The whole window. Reads the store and the command registry from `AppProvider`. */
export function Shell() {
  const store = useAppStore();
  const commands = useCommands();
  const enabled = useEnabled();
  const layout = useApp((s) => s.layout);
  const open = useApp((s) => !!s.project);
  const connection = useApp((s) => s.connection.status);
  const pending = useApp((s) => s.pending);
  const name = useApp((s) => s.project?.blueprint.name);
  const full = open && layout.center === "code";
  const beside = open && layout.center === "blueprint" && layout.split;
  // The rail buttons that show a panel are pressed exactly while that panel is the one shown.
  const changesShown = layout.bottom && layout.bottomTab === "changes";
  const runsShown = layout.right && layout.rightTab === "sessions";
  const sessions = commands.find((c) => c.id === "runs.sessions");
  const runsOn = !!sessions && enabled("runs.sessions");

  useEffect(() => {
    document.title = name ? `${name} - LEMON` : "LEMON";
  }, [name]);

  // Below 1000 CSS pixels the right panel closes once. The user can open it again.
  useEffect(() => {
    const check = () => store.getState().setNarrow(window.innerWidth < 1000);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, [store]);

  useEffect(() => {
    const root = document.documentElement;
    if (layout.theme === "light") root.dataset.theme = "light";
    else delete root.dataset.theme;
  }, [layout.theme]);

  useEffect(() => {
    const listener = (e: globalThis.KeyboardEvent) => {
      handleKey(e, commands);
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [commands]);

  return (
    <div
      className="shell"
      data-density={layout.density}
      aria-busy={pending > 0 || connection === "connecting"}
    >
      <TitleBar />
      <div className="banners">
        {extensions.flatMap((e) =>
          (e.banners ?? []).map((Banner, i) => <Banner key={e.id + ":" + i} />),
        )}
      </div>
      <div className="body">
        <nav className="rail" aria-label="Activity">
          <button
            type="button"
            className="rail-button"
            aria-label="Project"
            aria-pressed={layout.left && layout.leftView === "project"}
            title="Project (Ctrl+B)"
            onClick={() =>
              layout.left && layout.leftView === "project"
                ? store.getState().toggle("left")
                : store.getState().showLeft("project")
            }
          >
            <Files size={18} aria-hidden />
          </button>
          <button
            type="button"
            className="rail-button"
            aria-label="Search"
            aria-pressed={layout.left && layout.leftView === "search"}
            title="Search the project (Ctrl+Shift+F). The command field is Ctrl+K."
            onClick={() =>
              layout.left && layout.leftView === "search"
                ? store.getState().toggle("left")
                : void commands.find((c) => c.id === "view.search")?.run()
            }
          >
            <Search size={18} aria-hidden />
          </button>
          <button
            type="button"
            className="rail-button"
            aria-label="Changes"
            aria-pressed={changesShown}
            title="Changes: the Changes tab of the bottom panel (Ctrl+J hides the panel)"
            onClick={() =>
              changesShown
                ? store.getState().toggle("bottom")
                : store.getState().showPanel("bottom", "changes")
            }
          >
            <History size={18} aria-hidden />
          </button>
          <ReasonButton
            type="button"
            className="rail-button"
            aria-label="Runs"
            aria-pressed={runsShown}
            title={`Runs: Sessions in the right panel (${showChord("Shift+S")})`}
            reason={
              runsShown || runsOn ? null : (sessions?.reason ?? "Runs are not available now.")
            }
            onClick={() => (runsShown ? store.getState().toggle("right") : void sessions?.run())}
          >
            <CirclePlay size={18} aria-hidden />
          </ReasonButton>
        </nav>
        {layout.left && <Sidebar />}
        <div className="center">
          <CenterTabs full={full} open={open} />
          {!full && <Toolbar />}
          <main className="stage">
            <div className="workspace">
              <div className="canvas-pane" inert={full} aria-hidden={full || undefined}>
                {open ? <Canvas /> : <EmptyState />}
              </div>
              {beside && (
                <>
                  <Divider />
                  <div className="code-pane" style={{ width: layout.splitWidth }}>
                    <CodeView tabs />
                  </div>
                </>
              )}
            </div>
            {full && (
              <div className="code-full">
                <CodeView tabs={false} />
              </div>
            )}
          </main>
          {layout.bottom && (
            <>
              <HeightResizer />
              <TabPanel region="bottom" />
            </>
          )}
        </div>
        {layout.right && <TabPanel region="right" />}
      </div>
      <StatusBar />
      <Notices />
      <Dialogs />
      {extensions.flatMap((e) =>
        (e.overlays ?? []).map((Overlay, i) => <Overlay key={e.id + ":" + i} />),
      )}
    </div>
  );
}
