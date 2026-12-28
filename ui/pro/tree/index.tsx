// The files of the project (docs/desktop.md section 12.2): what changed today, who works where, and
// the copies of running work.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import type { ChangedPath } from "../../../shared/app.ts";
import {
  ContextMenu,
  IconButton,
  Menu,
  None,
  PaneHead,
  ShowLoaded,
  VirtualList,
  type MenuRow,
} from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useData } from "../../state/data.ts";
import { usePlace } from "../../state/view.ts";
import {
  copiesOf,
  readCodeAgain,
  useChanges,
  useCode,
  usePastOf,
  useRecorded,
  useRuns,
} from "../data/index.ts";
import { openInEditor, useFileRows } from "../file.tsx";
import { useFocus } from "../focus.ts";
import { kept } from "../side/kept.ts";
import { markFile, selectFile, usePro } from "../state.ts";
import { Copies } from "./Copies.tsx";
import { begin, isOpen, keptOf, setFilter, setOpen, show, useKept, type Filter } from "./open.ts";
import { folderOf } from "./paths.ts";
import { Row, type Change } from "./Row.tsx";
import { findName, openAtFirst, pathsOf, rowsOf, treeOf, waysTo, type Matters } from "./rows.ts";
import { whoIsAt, whoWasAt, worksNow, type Who } from "./who.ts";
import "./Tree.css";

const ROW = 21;
/** Above the first row, as in the drafts. */
const EDGE = 5;
/** Letters typed with less time between them are one name. */
const TYPING_MS = 700;

const samePaths = kept(pathsOf);

const NONE: readonly ChangedPath[] = [];

const useIsNow = () => usePro((pro) => pro.at === null);

/** What no commit holds. While another time is asked for, that of now is not shown as its own. */
function useChanged(): readonly ChangedPath[] {
  const isNow = useIsNow();
  return useChanges(({ until, files }) => ((until === null) === isNow ? files : NONE));
}

const NOBODY: Who = {};

/** The agents at the files on screen, and the files at which one of them works at that time. */
function useWho(): { who: Who; busy: () => string[] } {
  const isNow = useIsNow();
  const project = useRecorded((recorded) => recorded.project);
  const every = useData((data) => data.requests);
  const requests = useMemo(
    () => every.filter((request) => request.project === project),
    [every, project],
  );
  const since = useChanges((changes) => changes.since);
  const files = useChanged();
  const now = useRecorded(({ model }) => (isNow ? whoIsAt(model, requests, since, files) : NOBODY));
  const then = usePastOf((past, model) => whoWasAt(model, past));
  const busy = () =>
    then ? Object.keys(then) : [...worksNow(useRecorded.getState().model, requests).keys()];
  return { who: then ?? now, busy };
}

/** The files on screen, with how each changed. */
function useFiles() {
  const graph = useCode((code) => code.graph);
  const changed = useChanged();
  const notYet = usePastOf((past) => past.notYet);
  const gone = usePastOf((past) => past.gone);
  const then = useMemo(() => notYet && gone && { notYet, gone }, [notYet, gone]);
  const paths = samePaths(graph, changed, then);
  const changes = useMemo(
    () => new Map(changed.map(({ path, status }): [string, Change] => [path, status])),
    [changed],
  );
  return { paths, changes };
}

/** Decides once for a project which folders are open, when everything it goes by is there. */
function useBeginning(
  project: string,
  tree: ReturnType<typeof treeOf>,
  matters: () => Matters,
  isReady: boolean,
) {
  const box = useRef<HTMLDivElement>(null);
  const isNew = useKept((all) => keptOf(all, project).open === null);
  const graph = useCode((code) => code.graph);
  useLayoutEffect(() => {
    if (!isNew || !isReady || graph === null || !box.current) return;
    const room = Math.floor((box.current.clientHeight - EDGE) / ROW);
    begin(project, openAtFirst(tree, graph, matters(), room));
  });
  return box;
}

function Head({ project, folders }: { project: string; folders: () => string[] }) {
  const filter = useKept((all) => keptOf(all, project).filter);
  const row = (id: Filter, text: string): MenuRow => ({
    ...{ id, text, chosen: filter === id },
    onChoose: () => setFilter(project, id),
  });
  return (
    <PaneHead title={t("pro.files")}>
      <Menu
        align="end"
        rows={[
          row("all", t("pro.tree.all")),
          row("changed", t("pro.tree.changed")),
          row("agents", t("pro.tree.agents")),
        ]}
      >
        <IconButton
          icon="filter"
          label={
            filter === "all"
              ? t("pro.tree.filter")
              : t("pro.tree.filtered", { filter: t(`pro.tree.${filter}`) })
          }
          className={filter === "all" ? undefined : "tree-filtered"}
        />
      </Menu>
      <Menu
        align="end"
        rows={[
          {
            id: "open",
            text: t("pro.tree.openAll"),
            onChoose: () => setOpen(project, folders(), true),
          },
          {
            id: "close",
            text: t("pro.tree.closeAll"),
            onChoose: () => setOpen(project, folders(), false),
          },
        ]}
      >
        <IconButton icon="more" label={t("pro.tree.more")} />
      </Menu>
    </PaneHead>
  );
}

/** `project`: empty without one. There are no files then, and nothing to wait for. */
function Tree({ project }: { project: string }) {
  useLanguage();
  const { paths, changes } = useFiles();
  const { who, busy } = useWho();
  const { path: marked } = useFocus();
  const isNow = useIsNow();
  const runs = useRuns();
  const copies = useMemo(() => (isNow ? copiesOf(runs.data?.runs ?? []) : []), [runs.data, isNow]);

  const state = useKept((all) => keptOf(all, project));
  const { filter, shown } = state;
  const shownPaths = useMemo(() => {
    if (filter === "all") return paths;
    return paths.filter((path) => (filter === "changed" ? changes.has(path) : path in who));
  }, [paths, filter, changes, who]);
  const tree = useMemo(() => treeOf(shownPaths), [shownPaths]);
  const rows = useMemo(() => rowsOf(tree, (folder) => isOpen(state, folder)), [tree, state]);

  // A project that is read for the first time has no files yet; one that is read again has them.
  const isIndexed = useCode(
    ({ graph }) => graph !== null && (graph.indexing === null || graph.nodes.length > 0),
  );
  const isKnown = useChanges((all) => all.state !== "loading");
  const box = useBeginning(
    project,
    tree,
    () => ({ now: [...busy(), ...(marked === null ? [] : [marked])], changed: changes.keys() }),
    isIndexed && isKnown && runs.state !== "loading",
  );
  const hasBegun = state.open !== null || project === "";

  // The row the keys are at. A click marks the file too, the arrows only look.
  const [active, setActive] = useState(marked);
  useEffect(() => {
    if (!hasBegun || marked === shown) return;
    show(project, marked);
    if (marked !== null) setActive(marked);
  }, [project, marked, shown, hasBegun]);
  const at = useMemo(() => {
    // What was in a folder that closed is at the folder now.
    for (let path = active ?? ""; path !== ""; path = folderOf(path)) {
      const index = rows.findIndex((row) => row.path === path);
      if (index >= 0) return index;
    }
    return null;
  }, [rows, active]);
  const chosen = useMemo(
    () => (marked === null ? null : rows.findIndex((row) => row.path === marked)),
    [rows, marked],
  );

  const press = (index: number) => {
    const { path, open } = rows[index]!;
    setActive(path);
    if (open === null) selectFile(path);
    else setOpen(project, [path], !open);
  };
  const typed = useRef({ text: "", at: -Infinity });
  const onKey = (event: KeyboardEvent): boolean => {
    const { key, ctrlKey, altKey, metaKey, timeStamp } = event;
    if (ctrlKey || altKey || metaKey) return false;
    const row = at === null ? undefined : rows[at];
    if (key === "ArrowRight" && row) {
      if (row.open === false) setOpen(project, [row.path], true);
      else if (row.open) setActive(rows[at! + 1]!.path);
      return true;
    }
    if (key === "ArrowLeft" && row) {
      if (row.open) setOpen(project, [row.path], false);
      else if (row.depth > 0) setActive(folderOf(row.path));
      return true;
    }
    const isGoing = timeStamp - typed.current.at < TYPING_MS;
    if (key === " " && !isGoing) {
      if (at !== null) press(at);
      return true;
    }
    if (key === "*") {
      const beside = rows.filter(
        ({ path, open }) => open === false && folderOf(path) === folderOf(row?.path ?? ""),
      );
      setOpen(
        project,
        beside.map(({ path }) => path),
        true,
      );
      return true;
    }
    if (key.length !== 1) return false;
    typed.current = { text: isGoing ? typed.current.text + key : key, at: timeStamp };
    const found = findName(rows, typed.current.text, at ?? -1);
    if (found !== null) setActive(rows[found]!.path);
    return true;
  };

  // The menu is that of a file. The keys open it at the row they are at.
  const [asked, setAsked] = useState<string | null>(null);
  const menu = useFileRows(asked);
  const onMenu = (event: MouseEvent) => {
    const target = event.target as HTMLElement;
    const path = target.closest<HTMLElement>("[data-file]")?.dataset.file;
    if (path !== undefined) {
      setAsked(path);
      setActive(path);
      return markFile(path);
    }
    event.preventDefault();
    event.stopPropagation();
    if (target.getAttribute("role") !== "tree" || event.button === 2) return;
    const row = target.querySelector("[data-active] [data-file]");
    if (!row) return;
    const { left, bottom } = row.getBoundingClientRect();
    const place = { clientX: left + ROW, clientY: bottom };
    row.dispatchEvent(
      new window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, ...place }),
    );
  };

  const [place, keepPlace] = usePlace(`tree ${project}`);
  const drawRow = useCallback(
    (index: number) => {
      const { path, name, depth, open } = rows[index]!;
      return (
        <Row
          {...{ path, name, depth, open }}
          change={open === null ? changes.get(path) : undefined}
          agents={open === null ? who[path] : undefined}
        />
      );
    },
    [rows, changes, who],
  );

  return (
    <>
      <Head project={project} folders={() => [...waysTo(shownPaths)]} />
      <ContextMenu rows={menu} label={asked ?? undefined}>
        <div className="tree" ref={box} onContextMenuCapture={onMenu}>
          {!hasBegun || (project !== "" && !isIndexed) ? (
            <Reading />
          ) : rows.length > 0 || filter === "all" ? (
            <VirtualList
              label={t("pro.files")}
              count={rows.length}
              height={ROW}
              row={drawRow}
              rowKey={(index) => rows[index]!.path}
              tree={(index) => {
                const { depth, open, place: number, of } = rows[index]!;
                return { level: depth + 1, open: open ?? undefined, place: number, of };
              }}
              active={at}
              chosen={chosen}
              onActive={(index) => setActive(rows[index]!.path)}
              onOpen={(index) =>
                rows[index]!.open === null ? openInEditor(rows[index]!.path) : press(index)
              }
              onPress={(index, times) => {
                // A click that a screen reader sends has the count 0.
                if (times < 2) press(index);
                else if (times === 2 && rows[index]!.open === null) openInEditor(rows[index]!.path);
              }}
              onKey={onKey}
              place={place?.y}
              onPlace={(y) => keepPlace({ x: 0, y, zoom: 1 })}
            />
          ) : (
            <None>{t(filter === "changed" ? "pro.tree.noChanged" : "pro.tree.noAgents")}</None>
          )}
        </div>
      </ContextMenu>
      <Copies copies={copies} />
    </>
  );
}

/** Before the first answer. The map says how far the reading of a large project is. */
function Reading() {
  const problem = useCode((code) => (code.graph === null ? code.problem : null));
  const state = problem ? "failed" : "loading";
  return (
    <ShowLoaded
      of={{ data: null, state, problem, asking: false, again: readCodeAgain }}
      empty={null}
    >
      {() => null}
    </ShowLoaded>
  );
}

export function Files() {
  const project = useCode((code) => code.project) ?? "";
  return <Tree key={project} project={project} />;
}
