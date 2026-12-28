// The sets of a day at the left of the tab (docs/desktop.md section 12.7): who changed what and when,
// the newest first.
import { memo, useMemo, useState } from "react";
import type { ChangeSet } from "../../../shared/app.ts";
import type { Tool } from "../../../shared/journal.ts";
import {
  AGENTS,
  AgentMarks,
  Counts,
  Icon,
  IconButton,
  List,
  Menu,
  names,
  None,
  PaneHead,
  ShowLoaded,
  useNow,
  type MenuRow,
} from "../../base/index.ts";
import { currentLanguage, t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { readChangesAgain, taskName, useChanges, useRecorded, useTaskName } from "../data/index.ts";
import { openInEditor } from "../file.tsx";
import { openChanges, showAt, usePro } from "../state.ts";
import { dayStart, momentText, OWN, timeText } from "../timeline/calc/index.ts";
import { keyOf, type Who } from "./calc.ts";
import { useSets, useShown, useWho } from "./data.ts";

/** The marks of the agents of a set, a computer for the person's own edits. */
export const By = ({ agents }: { agents: readonly Tool[] }) =>
  agents.length > 0 ? <AgentMarks agents={agents} /> : <Icon name="laptop" size={13} />;

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const sumOf = (files: ChangeSet["files"]) =>
  files.reduce(
    (sum, { added, removed }) => ({ added: sum.added + added, removed: sum.removed + removed }),
    { added: 0, removed: 0 },
  );

/** So many files of the chosen set are named at first, and as many more with each press. */
const NAMED = 100;

const goTo = ({ task, run }: ChangeSet, path?: string) =>
  openChanges(task, path, run === null ? {} : { run });

/** The files of the chosen set. Each leads to its lines. */
function SetFiles({ set }: { set: ChangeSet }) {
  const [most, setMost] = useState(NAMED);
  const more = set.files.length - most;
  return (
    <>
      {set.files.slice(0, most).map(({ path, added, removed }) => (
        <button
          key={path}
          type="button"
          data-row=""
          className="set-file"
          data-tip={path}
          onClick={() => goTo(set, path)}
        >
          <code>{nameOf(path)}</code>
          <Counts added={added} removed={removed} />
        </button>
      ))}
      {more > 0 && (
        <button
          type="button"
          data-row=""
          className="set-file"
          onClick={() => setMost(most + NAMED)}
        >
          <span>{t("changes.files.more", { count: more })}</span>
        </button>
      )}
    </>
  );
}

function SetSum({ files }: { files: ChangeSet["files"] }) {
  const [first, ...others] = files;
  return (
    <span className="set-file">
      {first && others.length === 0 ? (
        <code>{nameOf(first.path)}</code>
      ) : (
        <span>{t("changes.files", { count: files.length })}</span>
      )}
      <Counts {...sumOf(files)} />
    </span>
  );
}

/** Drawn again only when something of this set changed. */
const SetRow = memo(function SetRow({ set, on }: { set: ChangeSet; on: boolean }) {
  useLanguage();
  const title = useTaskName(set.task);
  return (
    <li className={names("set", on && "set-on")}>
      <button
        type="button"
        data-row=""
        className="set-head"
        aria-current={on || undefined}
        onClick={() => goTo(set)}
      >
        <span>
          <By agents={set.agents} />
          <b className="ui-cut" data-tip-cut="">
            {title}
          </b>
          {set.reverted && <small>{t("changes.reverted")}</small>}
          <time>{timeText(set.at)}</time>
        </span>
        {!on && <SetSum files={set.files} />}
      </button>
      {on && <SetFiles set={set} />}
    </li>
  );
});

// ---- what is listed ---------------------------------------------------------------------------

function useFilterRows(): MenuRow[] {
  const sets = useChanges((changes) => changes.sets);
  const who = useWho((look) => look.who);
  const agents = useMemo(() => [...new Set(sets.flatMap((set) => set.agents))].sort(), [sets]);
  const row = (id: Who, text: string): MenuRow => ({
    id,
    text,
    chosen: who === id,
    onChoose: () => useWho.setState({ who: id }),
  });
  return [
    row("all", t("changes.filter.all")),
    { kind: "line", id: "one" },
    ...agents.map((agent) => row(agent, whoText(agent))),
    row(OWN, whoText(OWN)),
  ];
}

/** An editor with more tabs than this helps nobody. */
const OPENED = 20;

function useMoreRows(set: ChangeSet | null): MenuRow[] {
  const at = usePro((pro) => pro.at);
  const today = useNow(dayStart);
  const files = set?.files.filter(({ status }) => status !== "deleted") ?? [];
  return [
    {
      id: "open",
      text: t("changes.openAll"),
      icon: "open",
      off: files.length === 0 || files.length > OPENED,
      onChoose: () => files.forEach(({ path }) => openInEditor(path)),
    },
    { kind: "line", id: "day" },
    {
      id: "today",
      text: t("changes.day.today"),
      chosen: at === null,
      onChoose: () => showAt(null),
    },
    ...(at === null
      ? []
      : [
          {
            id: "earlier",
            text: momentText(at, currentLanguage(), today),
            chosen: true,
            onChoose: () => {},
          },
        ]),
  ];
}

/** `Changes today`, or until when at an earlier time. */
export function useDayTitle(): string {
  const at = usePro((pro) => pro.at);
  const today = useNow(dayStart);
  if (at === null) return t("changes.today");
  return t("changes.until", { time: momentText(at, currentLanguage(), today) });
}

const whoText = (who: Exclude<Who, "all">) => (who === OWN ? t("pro.task.own") : AGENTS[who].name);

/** Why no set is listed. */
export function useNoSets(): string {
  const who = useWho((look) => look.who);
  const some = useChanges(({ sets }) => sets.length > 0);
  const at = usePro((pro) => pro.at);
  if (!some || who === "all") return t(at === null ? "changes.none" : "changes.none.until");
  return who === OWN ? t("changes.none.own") : t("changes.none.by", { who: whoText(who) });
}

/** The state of the day as the parts that show a view's own data take it. */
export function useDay() {
  const state = useChanges((changes) => changes.state);
  const problem = useChanges((changes) => changes.problem);
  return { state, data: state, problem, asking: false, again: readChangesAgain };
}

export function Sets() {
  const sets = useSets();
  const shown = useShown();
  const day = useDay();
  const none = useNoSets();
  const title = useDayTitle();
  const who = useWho((look) => look.who);
  const filter = useFilterRows();
  const more = useMoreRows(shown?.set ?? null);
  // The history of a file is of no single set.
  const isDay = usePro((pro) => pro.history === null);
  const on = isDay && shown?.set ? keyOf(shown.set) : null;
  return (
    <>
      <PaneHead title={title}>
        <Menu label={t("changes.filter")} rows={filter} align="end">
          <IconButton
            icon="filter"
            name={
              who === "all"
                ? t("changes.filter.name")
                : t("changes.filter.by", { who: whoText(who) })
            }
            label={
              who === "all" ? t("changes.filter") : t("changes.filter.by", { who: whoText(who) })
            }
            data-on={who !== "all" || undefined}
          />
        </Menu>
        <Menu label={t("changes.more")} rows={more} align="end">
          <IconButton icon="more" label={t("changes.more")} name={t("changes.more.name")} />
        </Menu>
      </PaneHead>
      <ShowLoaded of={day} empty={null}>
        {() =>
          sets.length === 0 ? (
            <None>{none}</None>
          ) : (
            <List className="sets" label={title}>
              {sets.map(({ id, set }) => (
                <SetRow key={id} set={set} on={id === on} />
              ))}
            </List>
          )
        }
      </ShowLoaded>
    </>
  );
}

/** The sets as the rows of a menu, for a window without the list at the left. */
export function useSetRows(): MenuRow[] {
  const sets = useSets();
  const shown = useShown();
  const model = useRecorded((recorded) => recorded.model);
  const on = shown?.set ? keyOf(shown.set) : null;
  return sets.map(({ id, set }) => ({
    id,
    text: taskName(model, set.task),
    chosen: id === on,
    end: timeText(set.at),
    onChoose: () => goTo(set),
  }));
}
