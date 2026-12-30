// The code in the middle (SPEC.md 8.1): a tab for each open file, who changed the one on screen and
// for which step, its lines round what changed, and below them where a check failed. At an earlier
// moment it is the file as it was then. As the folder has it now the person can edit it (Edit.tsx). A
// file of a paired computer stands here as its folder has it now, with the name of that computer
// (docs/canvas-timeline.md section 15.3).
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { names } from "../../base/names.ts";
import { Cut, tip } from "../../base/Tooltip.tsx";
import { compareTexts } from "../../common/code/index.ts";
import {
  AgentMark,
  agentName,
  clockTime,
  CodeLines,
  KitButton,
  KitIcon,
  Lines,
  type Who,
} from "../../kit/index.ts";
import { around, type Shown } from "../../kit/around.ts";
import { t } from "../../l10n/index.ts";
import { useRecorded } from "../../pro/data/index.ts";
import { eventOf } from "../../pro/timeline/calc/index.ts";
import { nameOf } from "../../pro/tree/paths.ts";
import { giveBack } from "../../state/focus.ts";
import { useFar } from "../../state/far.ts";
import { useCommand } from "../../state/keys.ts";
import { useLoaded } from "../../state/loaded.ts";
import { whyNot } from "../../state/problem.ts";
import { useHostReady } from "../../state/shell.ts";
import { isAway, Where } from "../../where/index.ts";
import { useFolder } from "../changes/folder.ts";
import { useTimeline } from "../state.ts";
import {
  useMoment,
  useOnDisk,
  useShown,
  useText,
  useWork,
  type FileText,
  type FileThere,
} from "./data.ts";
import { Draft, EditButtons, Notice, Unsaved } from "./Edit.tsx";
import {
  edit,
  editable,
  forgetSaved,
  forgetTold,
  isUnsaved,
  keyOf,
  openThere,
  sayLarge,
  useEdits,
  wantCaret,
} from "./edits.ts";
import { failedCheck, isDocument, type FileChange, type Place } from "./files.ts";
import "./leave.ts";
import { useLocal } from "./local.ts";
import { IconButton } from "./parts.tsx";

/** So many unchanged lines stand round what changed. */
const AROUND = 3;
/** Nobody reads more lines than these here. */
const MOST_LINES = 5000;
/** What the name of one version takes of the head at most. */
const VERSION = 84;
/** The host tells of a change first, and is then asked for the lines. */
const TOLD_MS = 3000;

/** The place whose version of the file is on screen: the chosen one, else that of the last edit. */
function usePlaceOf(change: FileChange | undefined): Place | null {
  const chosen = useLocal(({ copy }) => (copy?.file === change?.path ? copy?.place : undefined));
  if (!change) return null;
  return change.places.find(({ id }) => id === chosen) ?? change.places[0] ?? null;
}

const authorOf = ({ edits, owner }: Place): Who | null => edits[0]?.who ?? owner;

/** What a version is called: by its agent, and by the letter where one agent has several. */
function versionName(place: Place, all: readonly Place[]): string {
  const author = authorOf(place);
  if (author === null) return t("time.code.folder");
  const isAlone = all.filter((one) => authorOf(one) === author).length < 2;
  const name = agentName(author);
  if (isAlone) return name;
  return place.letter === null ? t("time.code.folder") : `${name} ${place.letter.toUpperCase()}`;
}

function Versions({ change, place }: { change: FileChange; place: Place }) {
  return (
    <span className="tl-seg" role="group" aria-label={t("time.code.whose")}>
      {change.places.map((one) => (
        <button
          key={one.id}
          type="button"
          className={names(one === place && "tl-seg-on")}
          aria-pressed={one === place}
          onClick={() => useLocal.setState({ copy: { file: change.path, place: one.id } })}
        >
          {versionName(one, change.places)}
        </button>
      ))}
    </span>
  );
}

/** What a check that failed said of the file. */
function Failed({ project, path, event }: { project: string; path: string; event: number }) {
  const told = useLoaded("check.failed", { project, path }, { changed: event });
  if (told.data?.event !== event) return null;
  return told.data.tests.map(({ path: test, title, lines }, i) => (
    <div key={i} className="tl-terr" {...tip(test)}>
      <b>{title}</b>
      {lines.map((line, at) => (
        <span key={at}>{line}</span>
      ))}
    </div>
  ));
}

// ---- into the field and back -------------------------------------------------------------------

/** The rows of the lines on screen, as CodeLines draws them. */
const rowsIn = (box: Element) => [...(box.querySelector(".kit-code")?.children ?? [])];

/** The line of the file that stands at the top of the box. */
function topOf(box: Element, rows: readonly Shown[]): number {
  const { top } = box.getBoundingClientRect();
  const first = rowsIn(box).findIndex((row) => row.getBoundingClientRect().bottom > top + 1);
  return rows.slice(Math.max(0, first)).find((row) => row?.after)?.after ?? 1;
}

/** Puts a line there, or the next one where it is left out. */
function bringTo(box: Element, rows: readonly Shown[], line: number): void {
  const at = rows.findIndex((row) => row?.after && row.after >= line);
  const row = rowsIn(box).at(at);
  if (!row) return;
  const { top } = box.getBoundingClientRect();
  box.scrollTop = at === 0 ? 0 : box.scrollTop + row.getBoundingClientRect().top - top;
}

/**
 * What the person just saved, until the host tells of it itself. `changed` counts what the host of the
 * folder told of.
 */
function useSaved(
  of: string,
  place: Place | null,
  text: FileText | null,
  hash: string | null,
  changed: number,
) {
  const saved = useEdits((edits) => edits.saved[of]) ?? null;
  const isTold =
    saved !== null &&
    // Without a change in the list the lines are those of the file, with nothing marked.
    ((place?.run === null && text !== null && "after" in text && text.after === saved.text) ||
      (hash !== null && hash !== saved.was && hash !== saved.hash));
  // A text that is again what it was before the plan is in no list.
  const isNews = saved !== null && changed !== saved.changed;
  useEffect(() => {
    if (isTold) return forgetSaved(of);
    if (!isNews) return;
    const timer = setTimeout(() => forgetSaved(of), TOLD_MS);
    return () => clearTimeout(timer);
  }, [of, isTold, isNews]);
  // Who comes back to the file sees what the host says.
  useEffect(() => () => forgetSaved(of), [of]);
  return saved;
}

/** The files of paired computers with a tab: the one on screen, and those with text that is not saved. */
function useTabsThere(project: string | null, on: FileThere | null): readonly FileThere[] {
  const drafts = useEdits((edits) => edits.drafts);
  const projects = useFar((far) => far.projects);
  return useMemo(() => {
    const typed = Object.values(drafts).filter(isUnsaved);
    const others = projects
      .filter(({ here }) => here !== null && here === project)
      .flatMap(({ key, place }) =>
        typed
          .filter((draft) => draft.project === key)
          .map(({ path }): FileThere => ({ key, place, path })),
      )
      .filter(({ key, path }) => key !== on?.key || path !== on.path);
    return on ? [on, ...others] : others;
  }, [drafts, projects, project, on]);
}

// ---- the view ----------------------------------------------------------------------------------

export function Viewer({ width, drawer }: { width: number; drawer: boolean }) {
  const at = useMoment();
  const { project, files, open, far } = useWork();
  const file = far ? far.path : open.file;
  /** What a request names the folder of the file by. */
  const folder = far ? far.key : project;
  const { changed, isThere } = useFolder(far);
  const model = useRecorded((recorded) => recorded.model);
  const change = far ? undefined : files?.find(({ path }) => path === file);
  const place = usePlaceOf(change);
  const told = useText(file, place);
  const whole = useLocal((local) => local.whole);

  const of = folder !== null && file !== null ? keyOf(folder, file) : "";
  const onDisk = useOnDisk(file, place);
  const isEditing = useEdits(({ drafts }) => at === null && drafts[of] !== undefined);
  const saved = useSaved(of, place, told, onDisk?.hash ?? null, changed);
  const text = useMemo((): FileText | null => {
    if (saved === null) return told;
    const isListed = place?.run === null && told !== null && "before" in told;
    return { before: isListed ? told.before : saved.before, after: saved.text };
  }, [told, saved, place]);
  const isChanged = place !== null || saved !== null;

  const last = saved === null ? place?.edits[0] : undefined;
  const event = last ? eventOf(model, last.event) : null;
  const step = useShown((scene) => scene?.steps.find(({ id }) => id === event?.step)?.name ?? null);
  const failed = useMemo(
    () => (place === null ? null : failedCheck(model, event?.call ?? null, at)),
    [model, place, event, at],
  );
  const lines = useMemo(
    () => (text !== null && "before" in text ? compareTexts(text.before, text.after) : null),
    [text],
  );
  const rows = useMemo(
    () => lines && (isChanged && !whole ? around(lines, AROUND) : lines),
    [lines, isChanged, whole],
  );
  const counts = useMemo(() => {
    if (!lines || !isChanged) return null;
    const count = (sign: string) => lines.filter((line) => line.sign === sign).length;
    return { added: count("+"), removed: count("-") };
  }, [lines, isChanged]);

  // Another file begins at its first line. One that is saved again stays where it was read.
  const box = useRef<HTMLDivElement>(null);
  const shown = `${far?.key ?? ""} ${file} ${isEditing ? "" : (place?.id ?? "")}`;
  useEffect(() => {
    // A field knows where it was itself.
    if (box.current && !isEditing) box.current.scrollTop = 0;
  }, [shown]);

  const isReady = useHostReady() && isThere;
  const how = onDisk === null ? "no" : editable(onDisk);
  const start = () => {
    if (how === "large") return sayLarge(of);
    if (folder === null || file === null || !box.current) return;
    void edit(folder, file, topOf(box.current, rows ?? []));
  };
  const toField = { keys: "Ctrl E", run: () => wantCaret(true) };
  const toEdit = how === "no" ? null : { keys: "Ctrl E", off: !isReady, run: start };
  useCommand("file.edit", isEditing ? toField : toEdit);
  useEffect(() => () => forgetTold(of), [of]);

  // Where the field was the lines go on, and the keys with them.
  const left = useEdits((edits) => edits.left);
  useLayoutEffect(() => {
    const view = box.current;
    if (left === null || view === null || isEditing || (file !== null && text === null)) return;
    useEdits.setState({ left: null });
    if (left.of === of && rows) bringTo(view, rows, left.line);
    // Whoever wrote at the end of a long line wants to see how the lines begin.
    view.scrollLeft = 0;
    const { activeElement: now, body } = document;
    if (now === null || now === body || view.closest("section")?.contains(now)) giveBack(view);
  }, [left, isEditing, file, text, of, rows]);

  // A file with text that is not saved keeps its tab.
  const typed = useEdits(({ drafts }) =>
    Object.values(drafts)
      .filter((draft) => draft.project === project && isUnsaved(draft))
      .map(({ path }) => path)
      .join("\n"),
  );
  const tabs = [...new Set([...open.tabs, ...(typed === "" ? [] : typed.split("\n"))])];
  const tabsThere = useTabsThere(project, far);

  const author = saved === null ? place && authorOf(place) : "me";
  const name = author && agentName(author);
  const when = saved?.at ?? last?.at;
  const isSplit = !isEditing && saved === null && (change?.places.length ?? 0) > 1;
  // The head is one line. What the versions leave of it is for the rest, the first things first.
  const room = isSplit ? width - change!.places.length * VERSION : width;
  const isSlim = room < 460;
  const isTight = isSplit && room < 300;
  const isBare = isTight && room < 160;
  const head = () => {
    if (at !== null) {
      if (width >= (isSplit ? 640 : 460))
        return t("time.code.then", { name: name!, time: clockTime(at) });
      return isSplit ? clockTime(at) : `${name}, ${clockTime(at)}`;
    }
    if (when === undefined) return name;
    return isTight ? clockTime(when) : `${name}, ${clockTime(when)}`;
  };
  const canEdit = !isEditing && how === "yes";
  const hasCounts = !isSplit || room >= (failed ? 360 : canEdit ? 300 : 100);
  const tests = failed?.tests;
  const count = tests && `${tests.passed}/${tests.total}`;
  return (
    <section
      className="tl-viewer"
      aria-label={file ?? t("time.files")}
      data-region=""
      tabIndex={-1}
    >
      <div className="tl-ptab">
        {drawer && (
          <IconButton
            className="tl-ptab-icon tl-ptab-first"
            label={t("time.files.list")}
            onPress={() => useLocal.setState({ drawer: true })}
          >
            <KitIcon name="panel-left" size={16} />
          </IconButton>
        )}
        <div className="tl-ptab-row" role="group" aria-label={t("time.code.open")}>
          {tabsThere.map(({ key, path, place }) => (
            <button
              key={`${key} ${path}`}
              type="button"
              className={names("tl-ptab-one", key === far?.key && path === file && "tl-ptab-on")}
              aria-current={(key === far?.key && path === file) || undefined}
              {...tip(path)}
              onClick={() => openThere(key, path)}
            >
              {nameOf(path)}
              <Where place={place} className="tl-ptab-where" />
              <Unsaved of={keyOf(key, path)} />
            </button>
          ))}
          {tabs.map((path) => (
            <button
              key={path}
              type="button"
              className={names("tl-ptab-one", !far && path === file && "tl-ptab-on")}
              aria-current={(!far && path === file) || undefined}
              {...tip(path)}
              onClick={() => useTimeline.getState().set({ file: path })}
            >
              {nameOf(path)}
              {project !== null && <Unsaved of={keyOf(project, path)} />}
            </button>
          ))}
        </div>
      </div>
      {file !== null && (
        <div className={names("tl-vsub", isSlim && "tl-vsub-slim")}>
          {isEditing || author === null || author === undefined ? (
            <>
              <b>
                <Cut>{file}</Cut>
              </b>
              {!isEditing && !far && place === null && files !== null && (
                <span>{t("time.code.same")}</span>
              )}
            </>
          ) : (
            !isBare && (
              <>
                <AgentMark agent={author} size={15} />
                <b>{head()}</b>
                {step !== null && !isTight && <Cut className="tl-vsub-step">{step}</Cut>}
              </>
            )
          )}
          <Where place={far?.place ?? null} className="tl-vsub-where" />
          <span className="tl-vsub-end">
            {isEditing ? (
              <EditButtons of={of} isThere={isThere} />
            ) : (
              <>
                {change && place && isSplit && <Versions change={change} place={place} />}
                {failed && (
                  <em
                    className="tl-bad"
                    aria-label={tests ? t("time.check.count", tests) : t("time.check.failed")}
                    role="img"
                  >
                    {!count
                      ? t("time.check.failed")
                      : isSlim
                        ? count
                        : t("time.check.count", tests!)}
                  </em>
                )}
                {counts && hasCounts && <Lines className="tl-pm" {...counts} />}
                {canEdit && (
                  <KitButton small keys="Ctrl E" off={!isReady} onClick={start}>
                    {t("time.edit")}
                  </KitButton>
                )}
              </>
            )}
          </span>
        </div>
      )}
      {file !== null && at === null && (
        <Notice of={of} path={file} far={isEditing || onDisk ? far : null} />
      )}
      <div
        ref={box}
        className="tl-vcode"
        data-away={isAway(far?.place ?? null) ? "" : undefined}
        tabIndex={0}
        role="region"
        aria-label={file ?? undefined}
      >
        {isEditing ? (
          <Draft of={of} />
        ) : file === null ? (
          files !== null && <p className="tl-tree-none">{t("time.files.none")}</p>
        ) : (
          text !== null &&
          ("failed" in text ? (
            <p className="tl-tree-none">{whyNot(text.failed)}</p>
          ) : "missing" in text ? (
            <p className="tl-tree-none">{t(`changes.what.${text.missing}`)}</p>
          ) : (
            <CodeLines lines={rows!} max={MOST_LINES} plain={isDocument(file)} />
          ))
        )}
        {!isEditing && failed && project !== null && file !== null && (
          <Failed project={project} path={file} event={failed.id} />
        )}
        {!isEditing && isChanged && lines !== null && (
          <button
            type="button"
            className="tl-fullb"
            onClick={() => useLocal.setState({ whole: !whole })}
          >
            {t(whole ? "time.code.changes" : "time.code.whole")}
          </button>
        )}
      </div>
    </section>
  );
}
