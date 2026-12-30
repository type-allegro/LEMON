// The code of the set on screen (SPEC.md 8.9): its files as tabs, the one that was changed last first,
// and the lines round what changed in the file that is open.
import { useMemo, useState } from "react";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";
import { compareTexts } from "../../common/code/index.ts";
import { AgentMarks } from "../../kit/AgentMark.tsx";
import { CodeLines } from "../../kit/CodeLines.tsx";
import { KitButton } from "../../kit/KitButton.tsx";
import { Lines } from "../../kit/Lines.tsx";
import { useNarrowWindow } from "../../kit/narrow.ts";
import { clockTime } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { textsOf, whatOf, type Entry } from "../../pro/changes/calc.ts";
import { whyNot } from "../../state/problem.ts";
import { isAway, Where } from "../../where/index.ts";
import { openThere } from "../bench/edits.ts";
import { useTimeline } from "../state.ts";
import { useAt, useFolder, type FolderThere } from "./folder.ts";
import { baseOf, whoOf, type DaySet } from "./sets.ts";
import type { Problem } from "../../bridge.ts";
import "./code.css";

/** Unchanged lines round a change, and the most lines that are drawn. */
const ROUND = 3;
const MOST = 1500;
/** So many files have a tab. */
const TABS = 100;

/** A document has no colours of a program. */
const isPlain = (path: string) => /\.(md|markdown|txt|json)$/i.test(path);

/** What is said of a file whose lines did not change, such as one that is taken back or renamed. */
function besides(entry: Entry): string {
  const what = whatOf(entry).map((one) => t(`changes.what.${one}`));
  if (what.length > 0) return what.join(", ");
  return entry.reverted === null ? "" : t("changes.reverted");
}

function File({ entry, far }: { entry: Entry; far: FolderThere | undefined }) {
  const folder = useFolder(far);
  const { project } = folder;
  const { path, scope, version } = entry;
  const { data, problem } = useAt(
    folder,
    "changes.file",
    project ? { workspace: project, scope, path } : null,
    { changed: version },
  );
  const texts = useMemo(() => data && textsOf(entry, data), [data, entry]);
  const lines = useMemo(
    () => texts && !("missing" in texts) && compareTexts(texts.before, texts.after),
    [texts],
  );
  if (!texts) return problem && <p className="tl-code-note">{whyNot(problem)}</p>;
  if ("missing" in texts)
    return <p className="tl-code-note">{t(`changes.what.${texts.missing}`)}</p>;
  if (!lines || lines.every(({ sign }) => sign === " "))
    return <p className="tl-code-note">{besides(entry)}</p>;
  return <CodeLines lines={lines} context={ROUND} max={MOST} plain={isPlain(path)} />;
}

/**
 * Opens a file of a paired computer in the file view. There is no such text for an earlier moment, and
 * a narrow window has no file view.
 */
function Open({ far, entry: { path, status } }: { far: FolderThere; entry: Entry }) {
  const isNow = useTimeline((chosen) => chosen.at === null);
  const isNarrow = useNarrowWindow();
  if (!isNow || isNarrow || status === "deleted") return null;
  return (
    <KitButton
      small
      className="tl-code-open"
      off={isAway(far.place)}
      onClick={() => openThere(far.key, path)}
    >
      {t("farFiles.open")}
    </KitButton>
  );
}

export interface CodeProps {
  set: DaySet;
  name: string;
  entries: readonly Entry[];
  /** Why the files are not known. */
  problem: Problem | null;
}

export function Code({ set, name, entries, problem }: CodeProps) {
  const file = useTimeline((chosen) => chosen.file);
  const [chosen, choose] = useState<string | null>(null);
  // Of work in copies that is not merged each copy has a version of the file.
  const on =
    entries.find(({ id }) => id === chosen) ??
    entries.find(({ path }) => path === file) ??
    entries[0];
  const more = entries.length - TABS;
  const { far } = set;
  return (
    <div className="tl-code">
      <div className="tl-code-head">
        <AgentMarks agents={whoOf(set)} size={15} />
        {entries.length > 1 ? (
          <div className="tl-code-tabs">
            {entries.slice(0, TABS).map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={names("tl-code-tab", entry === on && "tl-code-tab-on")}
                aria-pressed={entry === on}
                {...tip(entry.path)}
                onClick={() => {
                  choose(entry.id);
                  // The views speak of the files of this computer.
                  if (!far) useTimeline.getState().set({ file: entry.path });
                }}
              >
                {baseOf(entry.path)}
                {entry.agents.length > 0 && <AgentMarks agents={entry.agents} size={13} />}
              </button>
            ))}
            {more > 0 && (
              <span className="tl-code-more">{t("changes.files.more", { count: more })}</span>
            )}
          </div>
        ) : (
          on && (
            <>
              <b {...tip(on.path)}>{baseOf(on.path)}</b>
              <span className="tl-code-of" data-tip-cut="">
                {name}, {clockTime(set.at)}
              </span>
            </>
          )
        )}
        <Where place={far?.place ?? null} className="tl-code-where" />
        {on && <Lines added={on.added} removed={on.removed} className="tl-code-count" />}
        {on && far && <Open far={far} entry={on} />}
      </div>
      {on ? (
        <div key={on.id} className="tl-code-lines" tabIndex={0} role="region" aria-label={on.path}>
          <File entry={on} far={far} />
        </div>
      ) : (
        problem && <p className="tl-code-note">{whyNot(problem)}</p>
      )}
    </div>
  );
}
