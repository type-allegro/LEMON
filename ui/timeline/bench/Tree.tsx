// The tree at the left (SPEC.md 8.1): the files by their folders, the features with the files their
// steps changed, and the functions of the code. What was changed has the marks of its agents and its
// lines, the rest is pale.
import { useMemo, type ReactNode } from "react";
import type { ChangeScope } from "../../../shared/changes.ts";
import type { FlowSymbolKind } from "../../../shared/flow.ts";
import { names } from "../../base/names.ts";
import { Cut, tip } from "../../base/Tooltip.tsx";
import { VirtualList } from "../../base/VirtualList.tsx";
import { AgentMarks, KitIcon, Lines } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useCode, useRecorded, useUses } from "../../pro/data/index.ts";
import { nameOf } from "../../pro/tree/paths.ts";
import { pathsOf } from "../../pro/tree/rows.ts";
import { useLoaded } from "../../state/loaded.ts";
import { useTimeline, type TreeTab } from "../state.ts";
import { useKept, useMoment, useShown, useWork } from "./data.ts";
import { asChanged, countsOf, filesFor, foldersOf, otherwise, type FileChange } from "./files.ts";
import { useLocal } from "./local.ts";
import { IconButton, panelOf, PanelTabs } from "./parts.tsx";

/** One line of the tree: a heading, a file or something else that is pressed, or a remark. */
interface Line {
  id: string;
  height: number;
  what: ReactNode;
}

const LOW = 19;
/** A finger needs more than the pointer. */
const lineHeight = (): number => (matchMedia("(pointer: coarse)").matches ? 30 : LOW);

const List = ({ label, lines }: { label: string; lines: readonly Line[] }) => {
  const heights = useMemo(() => (index: number) => lines[index]?.height ?? LOW, [lines]);
  return (
    <VirtualList
      className="tl-tree-list"
      label={label}
      count={lines.length}
      height={heights}
      rowKey={(index) => lines[index]?.id ?? index}
      row={(index) => lines[index]?.what}
    />
  );
};

/** Opens a file. The tree that lies over the code goes away with it. */
function choose(file: string): void {
  useTimeline.getState().set({ file });
  useLocal.setState({ drawer: false });
}

/** `deep`: it stands below a folder. */
function FileLine({
  path,
  change,
  deep,
  isOpen,
}: {
  path: string;
  change: FileChange | undefined;
  deep: boolean;
  isOpen: boolean;
}) {
  const counts = change && countsOf(change);
  return (
    <button
      type="button"
      className={names("tl-tf", deep && "tl-tf-deep", !change && "tl-pale", isOpen && "tl-tf-on")}
      aria-current={isOpen || undefined}
      {...tip(path)}
      onClick={() => choose(path)}
    >
      <Cut>{nameOf(path)}</Cut>
      {change && change.who.length > 0 && <AgentMarks agents={change.who} size={13} named />}
      {counts && <Lines className="tl-tf-end" {...counts} />}
    </button>
  );
}

/** Every file, also those of an earlier moment that are gone since. */
function useFileLines(): readonly Line[] {
  const { files, open } = useWork();
  const at = useMoment();
  const graph = useCode((code) => code.graph);
  const { events, calls } = useRecorded((recorded) => recorded.model);
  const then = useMemo(() => {
    if (at === null) return null;
    // What a conversation makes in its copy is not in the folder.
    const apart = new Set(calls.flatMap(({ id, run }) => (run === null ? [] : [id])));
    return otherwise(events, ({ call, kind }) => kind !== "merge" && apart.has(call ?? ""), at);
  }, [events, calls, at]);
  return useMemo(() => {
    const height = lineHeight();
    const changed = new Map(files?.map((file) => [file.path, file]));
    const known = pathsOf(graph, asChanged(files ?? []), then);
    // Until the code is read there are the changed files. One that is new in a copy is not in the folder.
    const paths = new Set([...known, ...changed.keys()]);
    return foldersOf([...paths]).flatMap((folder): Line[] => [
      ...(folder.path === ""
        ? []
        : [
            {
              id: `${folder.path}/`,
              height: LOW,
              what: (
                <p className="tl-tree-dir">
                  <Cut>{folder.path}</Cut>
                </p>
              ),
            },
          ]),
      ...folder.files.map(({ path }) => ({
        id: path,
        height,
        what: (
          <FileLine
            path={path}
            change={changed.get(path)}
            deep={folder.path !== ""}
            isOpen={path === open.file}
          />
        ),
      })),
    ]);
  }, [files, graph, then, open.file]);
}

const FEATURE = 32;
const NOTE = 22;

/** The features with the files their steps changed. */
function useFeatureLines(): readonly Line[] {
  const { files, open, purpose } = useWork();
  const features = useShown((scene) =>
    scene?.features.map(({ id, name, percent, steps }) => ({ id, name, percent, steps })),
  );
  return useMemo(() => {
    if (!features || files === null) return [];
    const height = lineHeight();
    const changed = new Map(files.map((file) => [file.path, file]));
    return features.flatMap(({ id, name, percent, steps }): Line[] => {
      const own = filesFor(files, new Set(steps), purpose);
      return [
        {
          id,
          height: FEATURE,
          what: (
            <p className="tl-tree-ft">
              <b>
                <Cut>{name}</Cut>
              </b>
              {percent !== null && <em className="tl-num">{`${percent}%`}</em>}
            </p>
          ),
        },
        ...(own.length === 0
          ? [
              {
                id: `${id}/`,
                height: NOTE,
                what: <p className="tl-tree-none">{t("time.files.none")}</p>,
              },
            ]
          : own.map((path) => ({
              id: `${id}/${path}`,
              height,
              what: (
                <FileLine
                  path={path}
                  change={changed.get(path)}
                  deep={false}
                  isOpen={path === open.file}
                />
              ),
            }))),
      ];
    });
  }, [features, files, open.file, purpose]);
}

/** A project with more files is asked for the functions of the changed ones alone. */
const MOST = 200;
const NO_PATHS: readonly string[] = [];

interface Known {
  path: string;
  name: string;
  isChanged: boolean;
}

/** The functions files take from each other, those that were changed first. */
function useFunctions(): readonly Known[] {
  const { project, files, since, until } = useWork();
  const graph = useCode((code) => code.graph);
  const [asked, changed] = useMemo(() => {
    const read = new Set(
      graph?.nodes.flatMap(({ level, path }) => (level === "file" ? [path] : [])),
    );
    const own = (files ?? []).map(({ path }) => path).filter((path) => read.has(path));
    return [read.size <= MOST ? [...read] : own.slice(0, MOST), own] as const;
  }, [graph, files]);
  const scope = useMemo<ChangeScope>(
    () => ({ since, ...(until !== null && { until }) }),
    [since, until],
  );
  const uses = useUses(files === null ? NO_PATHS : asked, scope).data?.uses;
  const params =
    project !== null && changed.length > 0
      ? { workspace: project, paths: changed.slice(0, MOST), scope }
      : null;
  const touched = useLoaded("flow.impact", params, { changed: graph?.revision }).data;
  const kept = useKept(uses ?? null, `${project}`);
  return useMemo(() => {
    const all = new Map<string, Known>();
    const put = (path: string, name: string, kind: FlowSymbolKind | null, isChanged: boolean) => {
      if (kind !== "function") return;
      const key = `${path}#${name}`;
      all.set(key, { path, name, isChanged: isChanged || (all.get(key)?.isChanged ?? false) });
    };
    for (const { path, symbol, kind } of touched?.changedSymbols ?? [])
      put(path, symbol, kind ?? null, true);
    for (const { to, symbol, kind, changed: isNew } of kept ?? [])
      put(to, symbol, kind, isNew === true);
    return [...all.values()].sort(
      (a, b) =>
        Number(b.isChanged) - Number(a.isChanged) ||
        (a.name < b.name ? -1 : a.name > b.name ? 1 : a.path < b.path ? -1 : 1),
    );
  }, [kept, touched]);
}

const FUNCTION = 24;

function Functions() {
  const { files } = useWork();
  const functions = useFunctions();
  const lines = useMemo(() => {
    const changed = new Map(files?.map((file) => [file.path, file]));
    const height = Math.max(FUNCTION, lineHeight());
    return functions.map(({ path, name, isChanged }): Line => {
      const who = changed.get(path)?.who ?? [];
      return {
        id: `${path}#${name}`,
        height,
        what: (
          <button
            type="button"
            className={names("tl-tf tl-tf-fn", !isChanged && "tl-pale")}
            {...tip(path)}
            onClick={() => {
              choose(path);
              useTimeline.getState().set({ tab: "flow" });
            }}
          >
            <Cut>{`${name}()`}</Cut>
            {isChanged && who.length > 0 && <AgentMarks agents={who} size={13} named />}
            <em>{nameOf(path)}</em>
          </button>
        ),
      };
    });
  }, [functions, files]);
  if (lines.length === 0) return <p className="tl-tree-none">{t("time.functions.none")}</p>;
  return <List label={t("time.functions")} lines={lines} />;
}

const Files = () => <List label={t("time.files")} lines={useFileLines()} />;
const Features = () => <List label={t("time.features")} lines={useFeatureLines()} />;

const SHOWS = { files: Files, features: Features, functions: Functions } as const;

/** `over`: it lies over the code, in a window without room beside it. */
export function Tree({ over = false }: { over?: boolean }) {
  const tab = useTimeline((chosen) => chosen.tree);
  const Shows = SHOWS[tab];
  return (
    <nav
      className={names("tl-tree", over && "tl-tree-over")}
      aria-label={t("time.files")}
      data-region=""
      tabIndex={-1}
    >
      <PanelTabs<TreeTab>
        name="tl-tree"
        label={t("time.files.list")}
        value={tab}
        tabs={[
          { id: "files", text: t("time.files") },
          { id: "features", text: t("time.features") },
          { id: "functions", text: t("time.functions") },
        ]}
        onChoose={(tree) => useTimeline.getState().set({ tree })}
      >
        {over && (
          <IconButton
            className="tl-ptab-icon"
            label={t("parts.dialog.close")}
            keys="Esc"
            onPress={() => useLocal.setState({ drawer: false })}
          >
            <KitIcon name="x" size={15} />
          </IconButton>
        )}
      </PanelTabs>
      <div className="tl-tree-body" {...panelOf("tl-tree", tab)}>
        <Shows />
      </div>
    </nav>
  );
}
