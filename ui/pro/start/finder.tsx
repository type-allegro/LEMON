// The finder (docs/desktop.md section 12.6): files, functions, tasks and commands in one list, the
// best match first. The field keeps the focus; the arrows choose in the list and Enter does it.
import {
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import type { FlowGraph } from "../../../shared/flow.ts";
import { AgentMark, Dialog, Icon, isEnter, TextField } from "../../base/index.ts";
import { currentLanguage, t } from "../../l10n/index.ts";
import { shownKeys } from "../../state/keys.ts";
import { useLoaded } from "../../state/loaded.ts";
import { taskName, useCode, usePast, useRecorded } from "../data/index.ts";
import { chooseSide, selectFile, selectTask, setFinding, usePro } from "../state.ts";
import { momentText, type Timeline } from "../timeline/calc/index.ts";
import { findCommands, type FoundCommand } from "./calc/commands.ts";
import {
  bestFirst,
  filesOf,
  findFiles,
  functionsOf,
  marksIn,
  wordsOf,
  type FoundFile,
  type FoundFunction,
  type Match,
  type Words,
} from "./calc/find.ts";
import { findTasks, usesOf, type FoundTask, type NamedTask } from "./calc/tasks.ts";
import { SPOT, useCommands, wordsForFile } from "./commands.ts";
import { markUsed, usedAt } from "./used.ts";
import "./finder.css";

/** The rows a group has at most: every group stays near while more than one has something. */
const MOST = { files: 8, functions: 8, tasks: 5, commands: 8 } as const;
/** What one answer of the host may hold. Its files stand in it too, and are not taken from it. */
const ASKED = 200;

// ---- what there is to find -------------------------------------------------------------------

/** Every file of the project: its source, its tests and all others. */
const pathsOf = (graph: FlowGraph | null): string[] => [
  ...new Set([
    ...(graph?.nodes.flatMap(({ level, path, tests }) => [
      ...(level === "file" ? [path] : []),
      ...(tests?.map((test) => test.path) ?? []),
    ]) ?? []),
    ...(graph?.others ?? []),
  ]),
];

function useFiles() {
  const graph = useCode((code) => code.graph);
  const past = usePast();
  return useMemo(() => {
    const paths = pathsOf(graph).filter((path) => !past?.notYet.has(path));
    return filesOf([...paths, ...(past?.gone ?? [])]);
  }, [graph, past]);
}

const tasksOf = (model: Timeline): NamedTask[] =>
  model.tracks.map(({ key, lanes }) => ({
    key,
    name: taskName(model, key),
    who: lanes.map(({ who }) => who),
  }));

/** The last answer until there is a newer one. */
function useLast<T>(value: T | null): T | null {
  const last = useRef<T | null>(null);
  useEffect(() => {
    if (value !== null) last.current = value;
  }, [value]);
  return value ?? last.current;
}

function useFunctions(words: Words): FoundFunction[] {
  const project = useRecorded((recorded) => recorded.project);
  const revision = useCode(({ graph }) => graph?.revision);
  // The host looks for one word. The longest leaves the least to look through for the others.
  const query = words.toSorted((a, b) => b.length - a.length)[0];
  // Each word is a question of its own, so an answer that comes late belongs to an older word.
  const { data } = useLoaded(
    "flow.find",
    project === null || query === undefined ? null : { workspace: project, query, limit: ASKED },
    { changed: revision },
  );
  const answer = useLast(data);
  if (query === undefined || answer === null) return [];
  return functionsOf(answer.matches, { words, used: usedAt("function"), most: MOST.functions });
}

// ---- the rows --------------------------------------------------------------------------------

interface Row {
  key: string;
  start: ReactNode;
  text: ReactNode;
  keys?: string;
  run: () => void;
}
interface Group {
  id: string;
  title: string;
  best: Match;
  rows: Row[];
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The letters that were typed are marked. A long text ends with dots and is whole at the pointer. */
function Marked({ text, words }: { text: string; words: Words }) {
  let end = 0;
  const parts = marksIn(text, words).flatMap(([from, to]) => {
    const before = text.slice(end, from);
    end = to;
    return [before, <mark key={from}>{text.slice(from, to)}</mark>];
  });
  return [...parts, text.slice(end)];
}

/** A sentence with a name in it. */
function Around({ text, children }: { text: string; children: ReactNode }) {
  const [before, after] = text.split(SPOT);
  return (
    <>
      {before}
      {children}
      {after}
    </>
  );
}

/** Goes to a file or a task: the panel at the right shows it, also in the narrow window. */
const show = (select: () => void) => () => {
  select();
  chooseSide("properties");
};

const fileRow = ({ path, name, folder }: FoundFile, words: Words): Row => ({
  key: `file ${path}`,
  start: <Icon name="file" size={14} weight={1.6} />,
  text: (
    <>
      <code className="ui-cut" data-tip-cut="">
        <Marked text={name} words={words} />
      </code>
      <small className="ui-cut" data-tip-cut="">
        <Marked text={folder} words={words} />
      </small>
    </>
  ),
  run: show(() => selectFile(path)),
});

/** What the host found may be a type or a value too: those are written with a capital letter. */
const called = (symbol: string) => (/^\p{Lu}/u.test(symbol) ? symbol : `${symbol}()`);

const functionRow = ({ key, path, symbol, line }: FoundFunction, words: Words): Row => ({
  key: `function ${key} ${line}`,
  start: <Icon name="code" size={14} weight={1.6} />,
  text: (
    <>
      <code className="ui-cut" data-tip-cut="">
        <Marked text={called(symbol)} words={words} />
      </code>
      <small className="ui-cut" data-tip-cut="">
        <Marked text={nameOf(path)} words={words} />
      </small>
    </>
  ),
  run: show(() => {
    markUsed("function", key);
    selectFile(path);
  }),
});

const taskRow = ({ key, name, who, file }: FoundTask, words: Words): Row => ({
  key: `task ${key}`,
  start: who.map((one) =>
    one === "person" ? (
      <Icon key={one} name="pencil" size={14} />
    ) : one === "other" ? null : (
      <AgentMark key={one} agent={one} />
    ),
  ),
  text: (
    <>
      <span className="ui-cut" data-tip-cut="">
        <Marked text={name} words={words} />
      </span>
      {file && (
        <small>
          <Around
            text={t("start.find.changed", {
              file: SPOT,
              time: momentText(file.at, currentLanguage(), Date.now()),
            })}
          >
            <Marked text={file.name} words={words} />
          </Around>
        </small>
      )}
    </>
  ),
  run: show(() => selectTask(key)),
});

const commandRow = (command: FoundCommand, words: Words): Row => {
  const { id, icon, text, file, within, keys, run } = command;
  const name = file === undefined ? null : <Marked text={file} words={words} />;
  return {
    key: `command ${id}`,
    start: <Icon name={icon} />,
    text: within ? (
      <span className="ui-cut" data-tip-cut="">
        <Around text={text}>
          <code>{name}</code>
        </Around>
      </span>
    ) : (
      <>
        <span>
          <Marked text={text} words={words} />
        </span>
        {name && <small>{name}</small>}
      </>
    ),
    keys,
    run: () => {
      markUsed("command", id);
      run();
    },
  };
};

function useGroups(words: Words): Group[] {
  const at = usePro((pro) => pro.at);
  const files = useFiles();
  const selected = usePro(({ selected: one }) => (one?.kind === "file" ? one.path : null));
  // What happens meanwhile does not move the rows under the hand: it counts from the next key on.
  const state = useRecorded((recorded) => recorded.state);
  const model = useMemo(() => useRecorded.getState().model, [at, state, words]);
  const { tasks, uses } = useMemo(
    () => ({ tasks: tasksOf(model), uses: usesOf(model, at) }),
    [at, model],
  );

  // Once for each word: an answer of the host draws the list again, and this looks at every file.
  const { foundFiles, meant } = useMemo(() => {
    const own = usedAt("file");
    const used = (path: string) => Math.max(own(path), uses.files.get(path) ?? 0);
    const best = (some: Words) => findFiles(files, some, used, 1)[0]?.path ?? null;
    const foundFiles = findFiles(files, words, used, MOST.files);
    const named = wordsForFile(words);
    const first = foundFiles[0]?.path ?? null;
    return {
      foundFiles,
      // Without a word the commands are about the file that is selected.
      meant:
        words.length === 0
          ? (selected ?? first)
          : named.length === 0
            ? (first ?? selected)
            : best(named),
    };
  }, [files, words, uses, selected]);

  const functions = useFunctions(words);
  const foundTasks = findTasks(tasks, uses, { words, used: usedAt("task"), most: MOST.tasks });
  const commands = findCommands(useCommands(meant), {
    ...{ words, used: usedAt("command"), most: MOST.commands },
  });

  const group = <T extends { match: Match }>(
    id: keyof typeof MOST,
    found: readonly T[],
    row: (one: T, words: Words) => Row,
  ): Group[] =>
    found.length === 0
      ? []
      : [
          {
            ...{ id, title: t(`start.find.${id}`), best: found[0]!.match },
            rows: found.map((one) => row(one, words)),
          },
        ];
  return bestFirst([
    ...group("files", foundFiles, fileRow),
    ...group("functions", functions, functionRow),
    ...group("tasks", foundTasks, taskRow),
    ...group("commands", commands, commandRow),
  ]);
}

// ---- the window ------------------------------------------------------------------------------

const ENTER = "Enter";
const STEPS: Readonly<Record<string, number>> = { ArrowDown: 1, ArrowUp: -1 };

const close = () => setFinding(false);

/** The finder is gone and the focus is back before anything else opens, so that keeps its own. */
function doIt({ run }: Row): void {
  flushSync(close);
  setTimeout(run);
}

export function Finder() {
  const id = useId();
  const [text, setText] = useState("");
  const [chosen, choose] = useState<string | null>(null);
  // A key is on screen before the list for it is made.
  const later = useDeferredValue(text);
  const words = useMemo(() => wordsOf(later), [later]);
  const groups = useGroups(words);
  const rows = groups.flatMap((group) => group.rows);
  const at = Math.max(
    0,
    rows.findIndex(({ key }) => key === chosen),
  );
  const now = rows[at];
  const nameOfRow = (key: string) => `${id} ${key}`.replaceAll(/\s/g, "_");

  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [now?.key]);

  const onKeyDown = (event: KeyboardEvent) => {
    const step = STEPS[event.key];
    if (step !== undefined && rows.length > 0) {
      event.preventDefault();
      choose(rows[(at + step + rows.length) % rows.length]!.key);
    } else if (isEnter(event) && now) {
      event.preventDefault();
      doIt(now);
    }
  };
  return (
    <Dialog open start="input" onClose={close} title={t("app.find")} className="start-find">
      <TextField
        icon="search"
        label={t("app.find")}
        value={text}
        onType={(next) => {
          setText(next);
          choose(null);
        }}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded={rows.length > 0}
        aria-autocomplete="list"
        aria-controls={id}
        aria-activedescendant={now && nameOfRow(now.key)}
      />
      <div ref={list} id={id} role="listbox" aria-label={t("start.find.found")}>
        {groups.map((group) => (
          <div key={group.id} role="group" aria-labelledby={`${id}-${group.id}`}>
            <h3 id={`${id}-${group.id}`}>{group.title}</h3>
            {group.rows.map((row) => (
              <div
                key={row.key}
                id={nameOfRow(row.key)}
                role="option"
                aria-selected={row === now}
                className="start-find-row"
                onPointerMove={() => row !== now && choose(row.key)}
                onClick={() => doIt(row)}
              >
                {row.start}
                {row.text}
                {row === now ? <kbd>{ENTER}</kbd> : row.keys && <kbd>{shownKeys(row.keys)}</kbd>}
              </div>
            ))}
          </div>
        ))}
      </div>
      <p role="status" className="start-find-none">
        {rows.length === 0 && later === text && t("start.find.nothing")}
      </p>
    </Dialog>
  );
}
