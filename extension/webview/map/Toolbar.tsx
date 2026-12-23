// Toolbar and Find input of the Project Map tab (docs/extension.md section 12.8).
import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { FlowLevel, FlowNode } from "../../src/shared/flow";
import { mapFileCount } from "../../src/shared/mapSummary";
import type { FromWebview, MapTabState } from "../../src/shared/messages";
import { keyLabel, t } from "../l10n";
import { radioGroupKeyDown, radioTabIndex } from "../radioGroup";
import { nodeName } from "./names";
import { formatReadAge } from "./overlays";

export interface ToolbarProps {
  state: MapTabState;
  findInputRef: RefObject<HTMLInputElement | null>;
  onPost: (message: FromWebview) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  onOpenInTab?: () => void;
  onPickMatch: (nodeId: string) => void;
}

/**
 * The opened path of the breadcrumb (section 12.8, `expense-cli › src`): from the workspace down
 * through each open folder, cluster or module that is the only one open where the one before it
 * is, so the breadcrumb ends at the current place and never lists siblings (G8-DESIGN-2 N-P2-15:
 * `shop-api › cli, core, report, storage`). A module at an open folder's own path (a folder that
 * is one module) is the same place as the folder and is not named again.
 */
export function openedPath(nodes: readonly FlowNode[]): FlowNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const open = nodes.filter((n) => n.open && n.level !== "file");
  const folderPaths = new Set(
    open.filter((n) => n.level === "folder" || n.level === "cluster").map((n) => n.path),
  );
  const places = open.filter((n) => !(n.level === "module" && folderPaths.has(n.path)));
  const isPlace = new Set(places.map((n) => n.id));
  const openParent = (n: FlowNode): string | null => {
    const seen = new Set<string>();
    let cur = n.parent;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      if (isPlace.has(cur)) return cur;
      cur = byId.get(cur)?.parent ?? null;
    }
    return null;
  };
  const path: FlowNode[] = [];
  let at: string | null = null;
  for (;;) {
    const here: FlowNode[] = places.filter((n) => openParent(n) === at);
    if (here.length !== 1) return path;
    path.push(here[0]!);
    at = here[0]!.id;
  }
}

/** `…` at the end of the toolbar: what one seldom changes. One choice today, `Show external`. */
function ToolbarMenu({
  external,
  onExternal,
}: {
  external: boolean;
  onExternal: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const itemRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) return;
    itemRef.current?.focus();
    const onDocDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, [open]);
  const close = () => {
    setOpen(false);
    buttonRef.current?.focus();
  };
  return (
    <div className="lm-menu-wrap" ref={wrapRef}>
      <button
        ref={buttonRef}
        type="button"
        className="lm-icon-btn"
        title={t("map.toolbar.more")}
        aria-label={t("map.toolbar.more")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="codicon codicon-ellipsis" aria-hidden="true" />
      </button>
      {open && (
        <div
          className="lm-find-list lm-menu"
          data-scroll
          role="menu"
          aria-label={t("map.toolbar.more")}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              close();
            } else if (e.key === "Tab") setOpen(false);
          }}
        >
          <button
            ref={itemRef}
            type="button"
            role="menuitemcheckbox"
            aria-checked={external}
            className="lm-find-item"
            title={t("map.toggle.externalHint")}
            onClick={() => {
              onExternal(!external);
              close();
            }}
          >
            <span
              className={`codicon codicon-check${external ? "" : " lm-menu-off"}`}
              aria-hidden="true"
            />
            <span>{t("map.toggle.external")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

export function Toolbar({
  state,
  findInputRef,
  onPost,
  onZoomIn,
  onZoomOut,
  onFit,
  onOpenInTab,
  onPickMatch,
}: ToolbarProps) {
  const { graph, workspace, host, toggles, activity, now } = state;
  const clustered = graph.clusters.length > 0 || graph.level === "cluster";
  const topLevel: FlowLevel = clustered ? "cluster" : "folder";
  const levels: { level: FlowLevel; label: string }[] = [
    {
      level: topLevel,
      label: clustered ? t("map.level.cluster") : t("map.level.folder"),
    },
    { level: "module", label: t("map.level.module") },
    { level: "file", label: t("map.level.file") },
  ];

  // At the cluster level the canvas is the whole project, whatever cluster is open in it (an
  // agent's opens by itself): the breadcrumb is the workspace alone, and a place follows once the
  // person goes into the modules (G8-DESIGN-4 N4-P2-26: `shop-api › 1 smaller folder`).
  const place = graph.level === "cluster" ? [] : openedPath(graph.nodes);
  // While the map shows its first reading in its middle, the toolbar says nothing of it: one
  // progress on the page, not three (G8-DESIGN-4 N4-P2-30).
  const firstReading = graph.indexing !== null && graph.nodes.length === 0;

  // `Show external` (section 12.2). The state sends no value for it: what the person chose for this
  // workspace, else whether the graph has external nodes.
  const [external, setExternal] = useState<{ of: string; on: boolean } | null>(null);
  const mapOf = `${host}:${workspace.id}`;
  const showsExternal =
    external?.of === mapOf ? external.on : graph.nodes.some((n) => n.level === "external");

  const [query, setQuery] = useState(state.find?.query ?? "");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (state.find && state.find.query !== query && query === "") {
      setQuery(state.find.query);
    }
  }, [state.find, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [state.find?.matches]);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocDown);
    return () => document.removeEventListener("mousedown", onDocDown);
  }, []);

  const matches = state.find?.matches ?? [];
  // Counted as the session window counts the line under its mini map (N3-P2-41).
  const totalFiles = mapFileCount(graph);
  const age = formatReadAge(graph.read, now);
  const infoText = graph.indexing
    ? graph.indexing.total > 0
      ? t("map.info.indexing", { done: graph.indexing.done, total: graph.indexing.total })
      : t("map.info.indexingStarting")
    : clustered
      ? t("map.info.clusters", {
          files: t("map.info.fileCount", { count: totalFiles }),
          clusters: t("map.info.clusterCount", { count: graph.clusters.length }),
          age,
        })
      : t("map.info.files", { count: totalFiles, age });

  const handleFindChange = (next: string) => {
    setQuery(next);
    setDropdownOpen(next.trim().length > 0);
    onPost({ type: "mapFind", host, workspace: workspace.id, query: next });
  };

  const chooseMatch = (nodeId: string) => {
    setDropdownOpen(false);
    onPickMatch(nodeId);
  };

  const handleFindKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      // Leaves the field only: in the session window, Escape on the map goes back to the session.
      e.stopPropagation();
      setDropdownOpen(false);
      e.currentTarget.blur();
      return;
    }
    if (e.key === "ArrowDown" && matches.length > 0) {
      e.preventDefault();
      setDropdownOpen(true);
      setActiveIdx((i) => (i + 1) % matches.length);
      return;
    }
    if (e.key === "ArrowUp" && matches.length > 0) {
      e.preventDefault();
      setDropdownOpen(true);
      setActiveIdx((i) => (i - 1 + matches.length) % matches.length);
      return;
    }
    if (e.key === "Enter" && matches.length > 0) {
      e.preventDefault();
      const chosen = matches[activeIdx] ?? matches[0];
      if (chosen) chooseMatch(chosen.node);
    }
  };

  const findShortcut = keyLabel("find");

  return (
    <header className="lm-tools" role="toolbar" aria-label={t("map.toolbar.aria")}>
      <nav className="lm-crumbs" aria-label={t("map.breadcrumbs.aria")}>
        <button
          type="button"
          className={`lm-crumb-btn${place.length === 0 ? " lm-crumb-current" : ""}`}
          onClick={() => onPost({ type: "mapLevel", level: topLevel })}
        >
          {workspace.name}
        </button>
        {place.map((n, i) => {
          const current = i === place.length - 1;
          return (
            <Fragment key={n.id}>
              <span className="codicon codicon-chevron-right lm-muted" aria-hidden="true" />
              {/* Named as the map names the box, in the person's language (K4-4). */}
              {n.level === "module" ? (
                <span className={current ? "lm-crumb-current" : undefined}>{nodeName(n)}</span>
              ) : (
                <button
                  type="button"
                  className={`lm-crumb-btn${current ? " lm-crumb-current" : ""}`}
                  onClick={() => onPost({ type: "mapLevel", level: "module" })}
                >
                  {nodeName(n)}
                </button>
              )}
            </Fragment>
          );
        })}
      </nav>

      {/* The level: a radio group in the shared look of webview.css (G8-DESIGN-7 P2-14). */}
      <div
        className="lm-seg"
        role="radiogroup"
        aria-label={t("map.levels.aria")}
        onKeyDown={radioGroupKeyDown}
      >
        {levels.map((item, index) => {
          const active = graph.level === item.level;
          return (
            <button
              key={item.level}
              type="button"
              role="radio"
              className="lm-seg-btn"
              aria-checked={active}
              tabIndex={radioTabIndex(
                active,
                levels.some((l) => l.level === graph.level),
                index === 0,
              )}
              onClick={() => onPost({ type: "mapLevel", level: item.level })}
            >
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      <label className="lm-toggle">
        <input
          type="checkbox"
          checked={toggles.path}
          onChange={(e) => onPost({ type: "mapOptions", path: e.target.checked })}
        />
        <span className="lm-toggle-box" aria-hidden="true">
          {toggles.path && <span className="codicon codicon-check" />}
        </span>
        <span>{t("map.toggle.path")}</span>
      </label>

      <label className="lm-toggle">
        <input
          type="checkbox"
          checked={toggles.checks}
          onChange={(e) => onPost({ type: "mapOptions", checks: e.target.checked })}
        />
        <span className="lm-toggle-box" aria-hidden="true">
          {toggles.checks && <span className="codicon codicon-check" />}
        </span>
        <span>{t("map.toggle.checks")}</span>
      </label>

      <label className="lm-toggle">
        <input
          type="checkbox"
          checked={toggles.decisions}
          onChange={(e) => onPost({ type: "mapOptions", decisions: e.target.checked })}
        />
        <span className="lm-toggle-box" aria-hidden="true">
          {toggles.decisions && <span className="codicon codicon-check" />}
        </span>
        <span>{t("map.toggle.decisions")}</span>
      </label>

      <select
        aria-label={t("map.activity.aria")}
        value={activity}
        onChange={(e) => onPost({ type: "mapOptions", activity: e.target.value })}
      >
        <option value="hour">{t("map.activity.hour")}</option>
        <option value="today">{t("map.activity.today")}</option>
        <option value="day">{t("map.activity.day")}</option>
        <option value="week">{t("map.activity.week")}</option>
      </select>

      {/* The index state, the search box and the zoom buttons are one unit at the end of the line,
          in every state of the map (G8-DESIGN-7 P2-12). */}
      <div className="lm-tools-right">
        {firstReading ? null : (
          <button
            type="button"
            className="lm-info-btn"
            title={t("map.info.refresh")}
            aria-label={t("map.info.refresh")}
            onClick={() => onPost({ type: "mapRefresh", host, workspace: workspace.id })}
          >
            <span
              className={`codicon ${graph.indexing ? "codicon-loading codicon-modifier-spin" : "codicon-sync"}`}
              aria-hidden="true"
            />
            <span>{infoText}</span>
          </button>
        )}

        {/* The search box and the zoom buttons go together: where the line has no room for both,
          the search box narrows, then both move to the next line, so the zoom buttons never stand
          alone on a line of their own (G8-DESIGN-5 N5-P2-14). */}
        <div className="lm-tools-end">
          <div className="lm-find-wrap" ref={wrapRef}>
            <div className="lm-find">
              <span className="codicon codicon-search lm-muted" aria-hidden="true" />
              <input
                ref={findInputRef}
                type="search"
                className="lm-find-input"
                value={query}
                placeholder={t("map.find.placeholder")}
                aria-label={t("map.find.placeholder")}
                onFocus={() => {
                  if (query.trim().length > 0) setDropdownOpen(true);
                }}
                onChange={(e) => handleFindChange(e.target.value)}
                onKeyDown={handleFindKey}
              />
              {query && (
                <button
                  type="button"
                  className="lm-icon-btn"
                  title={t("map.find.clear")}
                  aria-label={t("map.find.clear")}
                  onClick={() => handleFindChange("")}
                >
                  <span className="codicon codicon-close" aria-hidden="true" />
                </button>
              )}
              {findShortcut && !query && <span className="lm-kbd">{findShortcut}</span>}
            </div>

            {dropdownOpen && query.trim().length > 0 && (
              <div
                className="lm-find-list"
                data-scroll
                role="listbox"
                aria-label={t("map.find.results")}
              >
                {matches.length === 0 ? (
                  <p className="lm-find-empty">{t("map.find.empty")}</p>
                ) : (
                  matches.map((m, idx) => (
                    <button
                      key={`${m.node}:${m.symbol ?? ""}:${m.line ?? 0}`}
                      type="button"
                      role="option"
                      aria-selected={idx === activeIdx}
                      className={`lm-find-item${idx === activeIdx ? " lm-active" : ""}`}
                      onClick={() => chooseMatch(m.node)}
                    >
                      <span
                        className={`codicon ${m.symbol ? "codicon-symbol-method" : "codicon-file"}`}
                        aria-hidden="true"
                      />
                      <span>{m.symbol ?? m.path}</span>
                      <span className="lm-find-path">
                        {m.line ? `${m.path}:${m.line}` : m.path}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="lm-zoom-group">
            <button
              type="button"
              className="lm-icon-btn"
              title={t("map.zoom.out")}
              aria-label={t("map.zoom.out")}
              onClick={onZoomOut}
            >
              <span className="codicon codicon-zoom-out" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="lm-icon-btn"
              title={t("map.zoom.in")}
              aria-label={t("map.zoom.in")}
              onClick={onZoomIn}
            >
              <span className="codicon codicon-zoom-in" aria-hidden="true" />
            </button>
            <button
              type="button"
              className="lm-icon-btn"
              title={t("map.zoom.fit")}
              aria-label={t("map.zoom.fit")}
              onClick={onFit}
            >
              <span className="codicon codicon-screen-full" aria-hidden="true" />
            </button>
          </div>
        </div>

        <ToolbarMenu
          external={showsExternal}
          onExternal={(on) => {
            setExternal({ of: mapOf, on });
            onPost({ type: "mapOptions", external: on });
          }}
        />

        {onOpenInTab && (
          <button type="button" className="lm-btn lm-btn-secondary" onClick={onOpenInTab}>
            <span className="codicon codicon-link-external" aria-hidden="true" />
            <span>{t("map.openInTab")}</span>
          </button>
        )}
      </div>
    </header>
  );
}
