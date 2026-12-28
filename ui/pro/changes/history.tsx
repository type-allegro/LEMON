// Every set of the last days that changed one file (docs/desktop.md sections 12.2 and 12.7), the
// newest first, each with its lines and its undo.
import { memo, useEffect, useMemo, useReducer, useRef, type RefObject } from "react";
import type { ChangeSet } from "../../../shared/app.ts";
import type { ChangeEdit, ChangeScope } from "../../../shared/changes.ts";
import { Icon, IconButton, None, ShowLoaded, ToolRow, useNow } from "../../base/index.ts";
import { CodeHead, CodeView, type CodeFile, type CodeViewHandle } from "../../common/code/index.ts";
import { currentLanguage, t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { open } from "../../state/loaded.ts";
import { usePlace } from "../../state/view.ts";
import { taskName, useChanges, useRecorded } from "../data/index.ts";
import { openInEditor } from "../file.tsx";
import { closeHistory, usePro } from "../state.ts";
import { dayStart, momentText, titleOf } from "../timeline/calc/index.ts";
import { daysOf, entryOf, firstSentence, keyOf, scopeOf, type Entry } from "./calc.ts";
import { useFiles, useProject, useSplit } from "./data.ts";
import { bodyOf, UndoFile } from "./files.tsx";
import { LineTools } from "./lines.tsx";
import { By } from "./sets.tsx";
import { useShared, useTexts, type Text } from "./texts.ts";

/** How many days with a change of the file are read. */
const DAYS = 14;

interface DaySets {
  since: number;
  sets: readonly ChangeSet[];
}

/** The sets of days that are over, as far as the host answered, and whether all of them are there. */
function useOlder(project: string, days: readonly number[], changed: number) {
  const [turn, look] = useReducer((count: number) => count + 1, 0);
  const key = days.join(" ");
  const asked = useMemo(
    () =>
      days.map((since) => ({
        since,
        entry: open("app.changes", { project, since, until: dayStart(since, 1) - 1 }),
      })),
    [project, key],
  );
  useEffect(() => {
    const stops = asked.map(({ entry }) => entry.watch(look));
    return () => stops.forEach((stop) => stop());
  }, [asked]);
  // An undo of today can take back all that a set of another day changed.
  useEffect(() => asked.forEach(({ entry }) => entry.changed(String(changed))), [asked, changed]);
  return useMemo(() => {
    const answers = asked.map(({ since, entry }) => ({ since, now: entry.read() }));
    return {
      days: answers.map(({ since, now }): DaySets => ({ since, sets: now.data?.sets ?? [] })),
      whole: answers.every(({ now }) => now.state !== "loading"),
    };
  }, [asked, turn]);
}

/** One set as far as it changed the file. */
interface Past {
  id: string;
  set: ChangeSet;
  scope: ChangeScope;
  path: string;
  version: string;
}

function usePasts(project: string, path: string, edits: readonly ChangeEdit[]) {
  const at = usePro((pro) => pro.at);
  const { since, until, sets, state } = useChanges();
  const changed = useRecorded((recorded) => recorded.changed);
  const days = useMemo(() => {
    if (state === "loading") return [];
    const times = edits.filter((edit) => at === null || edit.at <= at).map((edit) => edit.at);
    return daysOf(times, dayStart)
      .slice(0, DAYS)
      .filter((day) => day !== since);
  }, [edits, at, since, state]);
  const older = useOlder(project, days, changed);
  const pasts = useShared(
    useMemo(
      () =>
        [{ since, sets }, ...older.days]
          .flatMap((day) =>
            day.sets.flatMap((set): Past[] => {
              const file = set.files.find((one) => one.path === path);
              if (!file) return [];
              const end = day.since === since ? until : dayStart(day.since, 1) - 1;
              const scope = scopeOf(set, { since: day.since, until: end });
              const version = JSON.stringify([scope, set.at, set.reverted, file]);
              return [{ id: `${day.since} ${keyOf(set)}`, set, scope, path, version }];
            }),
          )
          .sort((a, b) => b.set.at - a.set.at),
      [older, since, until, sets, path],
    ),
  );
  return { pasts, whole: older.whole && state !== "loading" };
}

// ---- how a set is shown ------------------------------------------------------------------------

/** What is known of the file in a set: at once what the list of sets says, then all of it. */
function entryIn({ id, set, scope, path }: Past, text: Text | undefined): Entry {
  if (text?.data) return { ...entryOf(text.data, scope), id };
  const file = set.files.find((one) => one.path === path)!;
  return {
    ...{ id, path, scope, status: file.status, added: file.added, removed: file.removed },
    ...{ agents: [], kinds: {}, why: null, letter: null, version: "", tree: "" },
    ...{ revertable: null, reverted: null },
  };
}

interface PastHeadProps {
  set: ChangeSet;
  entry: Entry;
  /** The first words of the instruction, for work whose events were not read. */
  asked: string | null;
}

const PastHead = memo(function PastHead({ set, entry, asked }: PastHeadProps) {
  useLanguage();
  const today = useNow(dayStart);
  const title = useRecorded(({ model }) =>
    set.agents.length > 0 && titleOf(model, set.task) === null && asked !== null
      ? asked
      : taskName(model, set.task),
  );
  return (
    <CodeHead
      title={title}
      isPath={false}
      start={<By agents={set.agents} />}
      added={entry.added}
      removed={entry.removed}
      why={entry.why}
    >
      <time className="past-time">{momentText(set.at, currentLanguage(), today)}</time>
      <UndoFile entry={entry} />
    </CodeHead>
  );
});

interface PastLinesProps {
  project: string;
  path: string;
  code: RefObject<CodeViewHandle | null>;
}

const NO_EDITS: readonly ChangeEdit[] = [];

function PastLines({ project, path, code }: PastLinesProps) {
  const [place, keepPlace] = usePlace(`history:${project} ${path}`);
  const list = useFiles(useMemo(() => ({ paths: [path] }), [path]));
  const edits = list.data?.files.find((file) => file.path === path)?.edits;
  const { pasts, whole } = usePasts(project, path, edits ?? NO_EDITS);
  const { texts, want, again } = useTexts(project, pasts);
  const [split] = useSplit();
  const language = useLanguage();
  const entries = useShared(
    useMemo(() => pasts.map((past) => entryIn(past, texts.get(past.id))), [pasts, texts]),
  );
  const files = useMemo(
    () =>
      pasts.map(({ id, set }, i): CodeFile => {
        const entry = entries[i]!;
        const text = texts.get(id);
        const said = text?.data?.edits.find(({ instruction }) => instruction)?.instruction;
        const asked = said ? firstSentence(said) : null;
        return {
          id,
          path,
          head: <PastHead set={set} entry={entry} asked={asked} />,
          body: bodyOf(entry, text, () => again(id)),
        };
      }),
    // What became of a file is said in the language of the window.
    [pasts, entries, texts, path, again, language],
  );
  return (
    <ShowLoaded of={list} empty={null}>
      {() =>
        files.length === 0 ? (
          whole && <None>{t("changes.history.none")}</None>
        ) : (
          <CodeView
            ref={code}
            label={path}
            files={files}
            split={split}
            onWant={want}
            place={place?.y}
            onPlace={(y) => keepPlace({ x: 0, y })}
          />
        )
      }
    </ShowLoaded>
  );
}

export function History({ path }: { path: string }) {
  const project = useProject();
  const code = useRef<CodeViewHandle>(null);
  return (
    <>
      <ToolRow label={t("changes.tools")}>
        <span className="lines-title">
          <Icon name="history" size={13} />
          <b>
            <code className="ui-cut" data-tip-cut="">
              {path}
            </code>
          </b>
        </span>
        <span className="ui-space" />
        <LineTools code={code} />
        <IconButton
          icon="open"
          label={t("changes.editor")}
          onClick={() => openInEditor(path, code.current?.where()?.line)}
        />
        <IconButton icon="x" label={t("changes.history.back")} onClick={closeHistory} />
      </ToolRow>
      {project !== null && <PastLines project={project} path={path} code={code} />}
    </>
  );
}
