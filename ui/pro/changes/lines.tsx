// The lines of a set in the centre of the tab (docs/desktop.md section 12.7): the bar with what is
// shown and how, and every file of it under the others.
import { useMemo, useRef, type RefObject } from "react";
import {
  AgentMark,
  Button,
  Cut,
  Icon,
  IconButton,
  Menu,
  None,
  Segmented,
  ShowLoaded,
  ToolRow,
} from "../../base/index.ts";
import { CodeView, type CodeFile, type CodeViewHandle } from "../../common/code/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useNarrow } from "../../state/narrow.ts";
import { usePanel } from "../../state/panels.ts";
import { usePlace } from "../../state/view.ts";
import { useChanges, useTaskName } from "../data/index.ts";
import { openInEditor } from "../file.tsx";
import { usePro, type Selected } from "../state.ts";
import { entriesOf, scopeOf, type Shown } from "./calc.ts";
import { useCopyOf, useFiles, useProject, useShown, useSplit } from "./data.ts";
import { bodyOf, FileHead } from "./files.tsx";
import { By, useDay, useNoSets, useSetRows } from "./sets.tsx";
import { useShared, useTexts } from "./texts.ts";

/** The buttons for the lines: how they stand, from change to change, and the editor. */
export function LineTools({ code }: { code: RefObject<CodeViewHandle | null> }) {
  const [split, setSplit] = useSplit();
  return (
    <>
      <Segmented
        label={t("changes.look")}
        value={split ? "split" : "unified"}
        choices={[
          { id: "unified", text: t("changes.unified") },
          { id: "split", text: t("changes.split") },
        ]}
        onChoose={(id) => setSplit(id === "split")}
      />
      <IconButton icon="up" label={t("changes.previous")} onClick={() => code.current?.go(-1)} />
      <IconButton icon="down" label={t("changes.next")} onClick={() => code.current?.go(1)} />
    </>
  );
}

// ---- what is on screen ------------------------------------------------------------------------

const MarkOf = ({ shown }: { shown: Shown }) => {
  const copy = useCopyOf(shown.run, shown.letter);
  if (shown.letter !== null) return copy && <AgentMark agent={copy.agent} />;
  return shown.set && <By agents={shown.set.agents} />;
};

/** The task of the lines. Without the list at the left it is also where another one is chosen. */
function Title({ shown }: { shown: Shown | null }) {
  const narrow = useNarrow();
  const isOpen = usePanel("files") !== false;
  const rows = useSetRows();
  const title = useTaskName(shown?.task ?? "");
  const text = shown ? title : t("changes.choose");
  if ((isOpen && !narrow) || rows.length === 0)
    return (
      shown && (
        <span className="lines-title">
          <MarkOf shown={shown} />
          <b className="ui-cut" data-tip-cut="">
            {text}
          </b>
        </span>
      )
    );
  return (
    <span className="lines-title">
      <Menu label={t("changes.choose")} rows={rows}>
        <Button kind="quiet" menu>
          {shown && <MarkOf shown={shown} />}
          <Cut>{text}</Cut>
        </Button>
      </Menu>
    </span>
  );
}

/** Which copy the lines are of (12.10). */
function CopyName({ shown }: { shown: Shown }) {
  const copy = useCopyOf(shown.run, shown.letter);
  return (
    <span className="lines-copy">
      <Icon name="branch" size={13} />
      {copy ? (
        <>
          {t("changes.copy")} <code>{copy.name}</code>
        </>
      ) : (
        t("changes.copy.gone")
      )}
    </span>
  );
}

// ---- the lines --------------------------------------------------------------------------------

/** Where the person asked to go, as long as the choice is the same. */
const goals = new WeakMap<Selected, { id: string }>();

function goalOf(selected: Selected | null): { id: string } | null {
  if (selected?.kind !== "task" || selected.path === undefined) return null;
  const goal = goals.get(selected) ?? { id: selected.path };
  goals.set(selected, goal);
  return goal;
}

interface SetLinesProps {
  project: string;
  shown: Shown;
  code: RefObject<CodeViewHandle | null>;
}

function SetLines({ project, shown, code }: SetLinesProps) {
  const { task, run, letter } = shown;
  const since = useChanges((changes) => changes.since);
  const until = useChanges((changes) => changes.until);
  const title = useTaskName(task);
  const [split] = useSplit();
  const language = useLanguage();
  const goal = usePro((pro) => goalOf(pro.selected));
  const [place, keepPlace] = usePlace(`changes:${project} ${task} ${run} ${letter}`);
  const scope = useMemo(() => scopeOf({ task, run }, { since, until }), [task, run, since, until]);
  const list = useFiles(scope);
  const files = list.data?.files;
  const entries = useShared(
    useMemo(() => entriesOf(files ?? [], scope, letter), [files, scope, letter]),
  );
  const { texts, want, again } = useTexts(project, entries);
  const drawn = useMemo(
    () =>
      entries.map((entry): CodeFile => ({
        id: entry.id,
        path: entry.path,
        head: <FileHead entry={entry} />,
        body: bodyOf(entry, texts.get(entry.id), () => again(entry.id)),
      })),
    // What became of a file is said in the language of the window.
    [entries, texts, again, language],
  );
  return (
    <ShowLoaded of={list} empty={null}>
      {() =>
        entries.length === 0 ? (
          <None>{t("changes.none.task", { task: title })}</None>
        ) : (
          <CodeView
            ref={code}
            label={title}
            files={drawn}
            split={split}
            onWant={want}
            show={goal}
            place={place?.y}
            onPlace={(y) => keepPlace({ x: 0, y })}
          />
        )
      }
    </ShowLoaded>
  );
}

export function DayLines() {
  const project = useProject();
  const shown = useShown();
  const day = useDay();
  const none = useNoSets();
  const title = useTaskName(shown?.task ?? "");
  const code = useRef<CodeViewHandle>(null);
  const hasLines =
    shown !== null && (shown.set !== null || shown.letter !== null || shown.run !== null);
  return (
    <>
      <ToolRow label={t("changes.tools")}>
        <Title shown={shown} />
        {shown?.letter != null && <CopyName shown={shown} />}
        <span className="ui-space" />
        {hasLines && (
          <>
            <LineTools code={code} />
            {/* The editor has the project's folder, not a copy of an agent. */}
            {shown.letter === null && (
              <IconButton
                icon="open"
                label={t("changes.editor")}
                onClick={() => {
                  const at = code.current?.where();
                  if (at) openInEditor(at.path, at.line);
                }}
              />
            )}
          </>
        )}
      </ToolRow>
      <ShowLoaded of={day} empty={null}>
        {() =>
          shown === null ? (
            <None>{none}</None>
          ) : hasLines && project !== null ? (
            <SetLines
              key={`${project} ${shown.task} ${shown.run} ${shown.letter}`}
              project={project}
              shown={shown}
              code={code}
            />
          ) : (
            <None>{t("changes.none.task", { task: title })}</None>
          )
        }
      </ShowLoaded>
    </>
  );
}
