// What a set of changes is about, at the right (docs/desktop.md section 12.7): the instruction, what
// it reaches, its checks and what was assumed. A task that changed nothing has what there is.
import { useMemo, type ReactNode } from "react";
import type { ChangeFile } from "../../../shared/changes.ts";
import type { Tool } from "../../../shared/journal.ts";
import {
  AGENTS,
  Button,
  Icon,
  Lines,
  Section,
  Subject,
  type IconName,
  type Line,
} from "../../base/index.ts";
import { useScrolls } from "../../common/asks/use.ts";
import { Told } from "../../common/asks/words.tsx";
import { currentLanguage, t, tc } from "../../l10n/index.ts";
import { useLoaded } from "../../state/loaded.ts";
import { useHostReady } from "../../state/shell.ts";
import {
  useCode,
  useChanges,
  useLedger,
  useRecorded,
  useRunsWith,
  useTaskName,
} from "../data/index.ts";
import { openInEditor } from "../file.tsx";
import { openDecisions, openDialog, usePro } from "../state.ts";
import { eventOf, momentText, taskOf, trackOf, type Timeline } from "../timeline/calc/index.ts";
import {
  assumedIn,
  checkedAfter,
  scopeOf,
  shownOf,
  undoAllOf,
  type Checked,
  type Shown,
} from "./calc.ts";
import { useCopyOf, useFiles, useProject } from "./data.ts";

/** How many entry points are named. */
const NAMED = 8;

/** A text with its `names` in the letters of a program. */
const withCode = (text: string): ReactNode[] =>
  text.split(/`([^`\n]+)`/).map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part));

/** What the person asked for, the whole of it. A long one scrolls. */
function Instruction({ text }: { text: string }) {
  const box = useScrolls<HTMLDivElement>();
  return (
    <Section title={t("changes.set.instruction")}>
      <div ref={box} className="set-said" role="group" aria-label={t("changes.set.instruction")}>
        <p>{withCode(text)}</p>
      </div>
    </Section>
  );
}

/** The instruction of the newest edit, else the message the task began with. */
function askedIn(files: readonly ChangeFile[], model: Timeline, task: string): string | null {
  const edits = files.flatMap((file) => file.edits).filter(({ instruction }) => instruction);
  const newest = edits.sort((a, b) => b.at - a.at)[0];
  if (newest) return newest.instruction;
  const events = trackOf(model, task)?.lanes.flatMap((lane) => lane.events) ?? [];
  const prompt = events.findLast((event) => event.kind === "prompt");
  const from = prompt ?? eventOf(model, events.findLast((event) => event.prompt)?.prompt ?? -1);
  return from ? tc(from.text) : null;
}

// ---- what it reaches --------------------------------------------------------------------------

function Reaches({ project, paths }: { project: string; paths: readonly string[] }) {
  const changed = useCode(({ graph }) => graph?.revision);
  const asked = paths.length === 0 ? null : { workspace: project, paths: [...paths] };
  const { data } = useLoaded("flow.impact", asked, { changed });
  if (!data) return null;
  // What a person types says more than the file it starts in.
  const commands = data.commands.map(({ name }) => name);
  const named = new Set(data.commands.map(({ entry }) => entry));
  const files = data.entries.filter((path) => !named.has(path));
  const entries = [
    ...commands.map((text) => ({ icon: "terminal" as const, text })),
    ...files.map((text) => ({ icon: "file" as const, text })),
  ];
  if (entries.length === 0) return null;
  const rows: Line[] = entries.slice(0, NAMED).map(({ icon, text }) => ({
    id: `${icon} ${text}`,
    start: <Icon name={icon} size={13} />,
    text: <code>{text}</code>,
  }));
  const more = entries.length - rows.length;
  if (more > 0) rows.push({ id: "more", text: t("changes.set.reaches.more", { count: more }) });
  return (
    <Section title={t("changes.set.reaches")}>
      <Lines rows={rows} />
    </Section>
  );
}

// ---- what was checked and assumed -------------------------------------------------------------

function CheckLine({ checked }: { checked: Checked | null }) {
  const ok = checked?.ok ?? null;
  // The check can fail though all of its tests passed.
  const isOnly = ok === false && checked?.tests?.passed === checked?.tests?.total;
  const [icon, text]: [IconName, string] =
    checked === null || ok === null
      ? ["warn", t(checked ? "changes.set.checks.untold" : "changes.set.checks.none")]
      : [
          ok ? "check" : "x",
          checked.tests
            ? t(isOnly ? "changes.set.checks.only" : "changes.set.checks.passed", checked.tests)
            : t(ok ? "changes.set.checks.good" : "changes.set.checks.bad"),
        ];
  const row: Line = {
    id: "check",
    start: <Icon name={icon} size={13} weight={ok === null ? undefined : 2.2} />,
    text,
    end: checked && <time>{momentText(checked.at, currentLanguage(), Date.now())}</time>,
  };
  return (
    <Section title={t("changes.set.checks")}>
      <div className="set-check" data-ok={ok ?? undefined}>
        <Lines rows={[row]} />
      </div>
    </Section>
  );
}

/** The checks of the merged result count for a Run that was applied. */
function useChecked(shown: Shown | null): Checked | null {
  const runs = useRunsWith(shown?.run ?? null);
  const model = useRecorded((recorded) => recorded.model);
  return useMemo(() => {
    if (!shown?.set) return null;
    const later = checkedAfter(model, shown.set.at);
    const result = runs?.find(({ id }) => id === shown.run)?.verification;
    if (!result || (later && later.ok !== null)) return later;
    const { passed: ok, at, testsPassed, testsFailed } = result;
    const tests =
      testsPassed === null
        ? null
        : { passed: testsPassed, total: testsPassed + (testsFailed ?? 0) };
    return { ok, at, tests };
  }, [shown, runs, model]);
}

function Assumed({ task, agents }: { task: string; agents: readonly Tool[] }) {
  const decisions = useLedger().data?.decisions;
  const model = useRecorded((recorded) => recorded.model);
  const rows = useMemo(() => {
    const track = trackOf(model, task);
    if (!track || !decisions) return [];
    return assumedIn(decisions, model, { ...track, agents });
  }, [decisions, model, task, agents]);
  if (rows.length === 0) return null;
  return (
    <Section title={t("changes.set.assumed")}>
      <Lines
        rows={rows.map(({ id, value, status }) => ({
          id: String(id),
          start: <Icon name={status === "assumption" ? "ask" : "check"} size={13} />,
          text: (
            <button type="button" className="set-link" onClick={() => openDecisions(id)}>
              <Told>{value.replace(/\.$/, "")}</Told>
            </button>
          ),
          end: status === "assumption" ? t("changes.set.open") : undefined,
        }))}
      />
    </Section>
  );
}

// ---- the whole --------------------------------------------------------------------------------

const isAgent = (who: string): who is Tool => who in AGENTS;

/** The agents of a task without changes, from what they did. */
const agentsOf = (model: Timeline, task: string): Tool[] =>
  trackOf(model, task)?.lanes.flatMap(({ who }) => (isAgent(who) ? [who] : [])) ?? [];

/** Who and when. */
function Note({ shown, agents, at }: { shown: Shown; agents: readonly Tool[]; at: number | null }) {
  const copy = useCopyOf(shown.run, shown.letter);
  if (copy)
    return (
      <>
        {t("changes.set.copy", { who: AGENTS[copy.agent].name })} <code>{copy.name}</code>
      </>
    );
  const time = at === null ? null : momentText(at, currentLanguage(), Date.now());
  const who = agents.map((agent) => AGENTS[agent].name).join(", ");
  if (who === "" || time === null) return who || time;
  return t("changes.set.note", { who, time });
}

const NO_FILES: readonly ChangeFile[] = [];

export function SetProperties({ task: key }: { task: string }) {
  const project = useProject();
  const selected = usePro((pro) => pro.selected);
  const now = usePro((pro) => pro.at === null);
  const { sets, since, until } = useChanges();
  const model = useRecorded((recorded) => recorded.model);
  const ready = useHostReady();
  const chosen = selected?.kind === "task" && selected.key === key;
  const shown = useMemo(
    () => shownOf(chosen ? selected : { kind: "task", key }, sets)!,
    [chosen, selected, key, sets],
  );
  const { task, set, run, letter } = shown;
  const title = useTaskName(task);
  const scope = useMemo(
    () => (set || run !== null ? scopeOf({ task, run }, { since, until }) : null),
    [set, task, run, since, until],
  );
  const all = useFiles(scope).data?.files ?? NO_FILES;
  const files = useMemo(
    () =>
      letter === null
        ? all
        : all.filter(({ run }) => run?.parts.some(({ agent }) => agent === letter)),
    [all, letter],
  );
  const agents = useMemo(() => set?.agents ?? agentsOf(model, task), [set, model, task]);
  const checked = useChecked(shown);
  const undo = now && set && !set.reverted && scope ? undoAllOf(files, scope) : null;
  const path = selected?.kind === "task" ? selected.path : undefined;
  const opens = set?.files.find((file) => file.path === path) ?? set?.files[0];
  const asked = useMemo(() => askedIn(files, model, task), [files, model, task]);
  const at = set?.at ?? trackOf(model, task)?.first ?? null;
  if (project === null) return null;
  return (
    <div className="set-about">
      <Subject
        title={title}
        note={<Note shown={shown} agents={agents} at={at} />}
        // An instruction without a plan is named by its own first words.
        brief={asked !== null && taskOf(task).kind === "prompt"}
      >
        {set && (
          <>
            {undo && (
              <Button
                icon="undo"
                off={!ready}
                onClick={() => openDialog({ kind: "undo", target: undo })}
              >
                {t("changes.undoAll")}
              </Button>
            )}
            {opens && (
              <Button icon="open" onClick={() => openInEditor(opens.path)}>
                {t("changes.editor")}
              </Button>
            )}
          </>
        )}
      </Subject>
      {asked && <Instruction text={asked} />}
      <Reaches project={project} paths={files.map((file) => file.path)} />
      {set && <CheckLine checked={checked} />}
      <Assumed task={task} agents={agents} />
    </div>
  );
}
