// The plan at 200 % (docs/canvas-timeline.md section 12): the steps in the order and with the lines
// they have at 100 %, each as a wide block with the code it changed and how its commands went.
import { memo, useCallback, useMemo, useState } from "react";
import { names } from "../../base/names.ts";
import { tip } from "../../base/Tooltip.tsx";
import { AgentMarks } from "../../kit/AgentMark.tsx";
import { CodeLines } from "../../kit/CodeLines.tsx";
import { StateMark, type StepState } from "../../kit/StateMark.tsx";
import { clockTime } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { markOf } from "../../scene/mark.ts";
import type { SceneStep } from "../../scene/types.ts";
import { useData, useProject } from "../../state/data.ts";
import { share } from "../../state/share.ts";
import { useHostReady } from "../../state/shell.ts";
import { isAway as isPlaceAway, Where } from "../../where/index.ts";
import { whyOf } from "../side/StepCard.tsx";
import { useCanvas } from "../state.ts";
import { layoutOf, type Box } from "../world/layout.ts";
import { letters } from "../world/letters.ts";
import { wiresOf } from "../world/paths.ts";
import { askedFor, conflictOf, linesOf, type Conflict, type Shown } from "../world/shown.ts";
import { Wires } from "../world/Wires.tsx";
import { Corner, placed } from "./Far.tsx";
import { deepOf, DEEP_ROOM, DEEP_WAYS, heightOf, linesIn } from "./places.ts";
import { Reads, useWorks, type Change } from "./reads.tsx";
import { isElsewhere, MOST, resultsOf, wantedOf, type Result, type Work } from "./work.ts";

const NOT_HELD: ReadonlySet<string> = new Set();
/** A sentence of an agent takes three lines at most. */
const LEAD_LINES = 3;
/** The words below the name are drawn in 16 pixels, and measured in the 13 of a second line. */
const widthOf = (text: string) => (letters.line(text) * 16) / 13;

/** What a step waits for, as its block at 100 % says it. */
interface Asks {
  number: number | null;
  line: string | null;
  conflict: Conflict | null;
  /** The minutes it waits. */
  waited: number | null;
}

/** What stands in the block of a step. */
interface Inside {
  step: SceneStep;
  /** The time and the file of its last change; without one when it was done or an undo set it back. */
  time: string | null;
  path: string | null;
  asks: Asks | null;
  lead: { text: string; lines: number } | null;
  change: Change | null;
  tasks: SceneStep["tasks"];
  results: readonly Result[];
}

/** The words below the name. Where the code is, they would say again what it shows. */
function leadOf(step: SceneStep, minutes: number | undefined, hasEdit: boolean): string | null {
  switch (step.look) {
    case "todo":
      if (step.undone !== null) return null;
      return step.tasks.map(({ name }) => name).join(", ") || null;
    case "dropped":
      return whyOf(step);
    case "doing":
      if (step.limit !== null) return t("kit.state.limit");
      return hasEdit ? null : (linesOf(step, minutes, undefined, null, null)[0] ?? null);
    case "stopped":
      return linesOf(step, minutes, undefined, null, null)[0] ?? null;
    default:
      return null;
  }
}

function insideOf(
  step: SceneStep,
  { requests, minutes }: Pick<Shown, "requests" | "minutes">,
  branch: string | null,
  work: Work | undefined,
  change: Change | null,
): Inside {
  const { id, look, undone, ended, number } = step;
  // Until the lines of a newer edit are here the block is about the one whose lines it has.
  const edit = look === "todo" ? null : (change?.edit ?? work?.edit ?? null);
  const at = edit ? (edit.until ?? edit.at) : look === "done" ? ended : null;
  const asked = look === "waiting" ? requests.find((one) => one.id === step.request) : undefined;
  const conflict = conflictOf(asked);
  // The code of a paired computer is not here, so the block says what its agent does.
  const text = leadOf(step, minutes[id], edit !== null && !isElsewhere(edit));
  const lines = text === null ? 0 : linesIn(text, DEEP_ROOM, widthOf);
  return {
    step,
    time:
      undone !== null
        ? t("kit.undone.at", { time: clockTime(undone) })
        : at === null
          ? null
          : clockTime(at),
    path: edit?.files.at(-1) ?? null,
    asks:
      look === "waiting"
        ? {
            ...{ number, conflict, waited: minutes[id] ?? null },
            line: asked?.request && !conflict ? askedFor(asked.request, branch) : null,
          }
        : null,
    lead: text === null ? null : { text, lines: Math.min(LEAD_LINES, lines) },
    change: change && change.lines.length > 0 ? change : null,
    // One to do says them below its name, and nobody works at a dropped one any more. One that an undo
    // set back keeps the list it had.
    tasks: (look === "todo" && undone === null) || look === "dropped" ? [] : step.tasks,
    results: look === "todo" ? [] : resultsOf(work),
  };
}

const tallOf = ({ asks, lead, change, tasks, results }: Inside): number =>
  heightOf({
    lead: asks ? 1 : (lead?.lines ?? 0),
    code: change && {
      rows: Math.min(MOST, change.lines.length),
      gaps: change.lines.slice(0, MOST).filter((line) => line === null).length,
      hasMore: change.lines.length > MOST,
    },
    ...{ tasks: tasks.length, results: results.length },
  });

/** Keeps the parts of an answer that did not change, so that only what is new is drawn again. */
function useKept<T>(next: T): T {
  const keep = useMemo(() => {
    let last: T | undefined;
    return (now: T): T => (last = share(last, now));
  }, []);
  return keep(next);
}

const DOCUMENT = /\.(?:md|txt)$/i;

const Asked = ({ line, conflict, waited }: Asks) => (
  <p className="cv-l-lead cv-l-asks">
    {line !== null && <span data-tip-cut="">{line}</span>}
    {conflict?.input != null && <code data-tip-cut="">{conflict.input}</code>}
    {conflict?.answers.map(({ side, agents, answer }) => (
      <span key={side} data-tip-cut="">
        <AgentMarks agents={agents} size={16} />
        {answer !== null && ` ${answer}`}
      </span>
    ))}
    {waited !== null && (
      <b>{waited < 1 ? t("canvas.step.waitsNow") : t("canvas.step.waits", { count: waited })}</b>
    )}
  </p>
);

/** Its tasks. Of a step that is being done the first open one is the one its agent is at. */
function Tasks({ step: { look }, tasks }: Pick<Inside, "step" | "tasks">) {
  const now = look === "doing" ? tasks.findIndex(({ done }) => !done) : -1;
  return (
    <ul className="cv-l-tasks">
      {tasks.map(({ name, done }, i) => {
        const state: StepState = done ? "done" : i === now ? "doing" : "todo";
        return (
          <li key={i}>
            <StateMark state={state} color={i === now ? "var(--a, currentColor)" : undefined} />
            <span data-tip-cut="">{name}</span>
          </li>
        );
      })}
    </ul>
  );
}

const Results = ({ results }: Pick<Inside, "results">) => (
  <div className="cv-l-results">
    <b>{t("canvas.deep.result")}</b>
    {results.map(({ id, words, isCommand, went }) => (
      <div key={id}>
        <code data-tip-cut="">{isCommand ? `$ ${words}` : words}</code>
        <code>{went}</code>
      </div>
    ))}
  </div>
);

interface BlockProps {
  inside: Inside;
  box: Box;
  /** The board stands at it. */
  isMiddle: boolean;
  onPress: (id: string) => void;
}

const Block = memo(function Block({ inside, box, isMiddle, onPress }: BlockProps) {
  useLanguage();
  const { step, time, path, asks, lead, change, tasks, results } = inside;
  const { id, name, look, undone, limit, part, agents } = step;
  const place = step.place ?? null;
  const isMute = isPlaceAway(place);
  const agent = isMute ? undefined : agents[0];
  const isDoing = look === "doing" && agent !== undefined;
  // Whose two answers they are stands beside each.
  const marks = look === "todo" || look === "dropped" || asks?.conflict ? [] : agents;
  const file = path?.split("/").at(-1);
  return (
    <div
      className={names(
        `cv-l-deep cv-l-${look}`,
        undone !== null && "cv-l-undone",
        isMute && "cv-l-mute",
        isDoing && `kit-of-${agent}`,
        isMiddle && "cv-l-middle",
      )}
      style={placed(box)}
      data-step={id}
      onClick={() => onPress(id)}
    >
      {/* It lies below all of the block, so what the block says is read by itself. */}
      <button type="button" aria-label={name} aria-current={isMiddle || undefined} />
      <div className="cv-l-title">
        <StateMark
          state={markOf(step)}
          size={24}
          color={isDoing && limit === null ? "var(--a)" : undefined}
          part={part ?? undefined}
        />
        <b data-tip-cut="">{name}</b>
        {(marks.length > 0 || time !== null || place) && (
          <span className="cv-l-when">
            {marks.length > 0 && <AgentMarks agents={marks} size={20} />}
            {look !== "todo" && look !== "dropped" && <Where place={place} />}
            {time !== null && (
              <span data-tip-cut="" {...(path === null ? {} : tip(path))}>
                {file === undefined ? time : `${time}, ${file}`}
              </span>
            )}
          </span>
        )}
      </div>
      {asks && <Asked {...asks} />}
      {lead && (
        <p className="cv-l-lead" data-tip-cut="" style={{ WebkitLineClamp: lead.lines }}>
          {lead.text}
        </p>
      )}
      {change && (
        <div className="cv-l-code">
          <CodeLines lines={change.lines} max={MOST} plain={DOCUMENT.test(change.path)} />
        </div>
      )}
      {tasks.length > 0 && <Tasks step={step} tasks={tasks} />}
      {results.length > 0 && <Results results={results} />}
      {asks && asks.number !== null && <Corner number={asks.number} />}
    </div>
  );
});

export function Deep({ project, shown }: { project: string; shown: Shown }) {
  useLanguage();
  const { plan, features, steps, requests, minutes } = shown;
  const branch = useProject()?.branch ?? null;
  const calls = useData((data) => data.calls);
  const isAway = !useHostReady();
  const { works, isRead } = useWorks(project, plan.created);
  const focus = useCanvas((canvas) => canvas.focus);
  const set = useCanvas((canvas) => canvas.set);

  const [changes, setChanges] = useState<ReadonlyMap<string, Change>>(() => new Map());
  const put = useCallback(
    (step: string, change: Change) => setChanges((before) => new Map(before).set(step, change)),
    [],
  );
  const wanted = useMemo(
    () =>
      steps.flatMap((step) => wantedOf(step, works.get(step.id)?.edit, calls, plan.created) ?? []),
    [steps, works, calls, plan.created],
  );
  // The board puts one step in its middle, so the blocks come once it is known how high they are.
  const [hasBegun, setHasBegun] = useState(false);
  const isThere = isAway || (isRead && wanted.every(({ step }) => changes.has(step)));
  if (isThere && !hasBegun) setHasBegun(true);

  const has = new Set(wanted.map(({ step }) => step));
  const insides = useKept(
    steps.map((step) =>
      insideOf(
        step,
        { requests, minutes },
        branch,
        works.get(step.id),
        has.has(step.id) ? (changes.get(step.id) ?? null) : null,
      ),
    ),
  );
  const layout = useMemo(() => {
    const plain = insides.map(({ step }) => ({ ...step, shows: 0 }));
    const heights = new Map(insides.map((inside) => [inside.step.id, tallOf(inside)]));
    return deepOf(layoutOf(features, plain, letters), heights);
  }, [features, insides]);
  const wires = useMemo(
    () => wiresOf(layout, steps, { isDone: false, held: NOT_HELD }, DEEP_WAYS),
    [layout, steps],
  );
  // It comes to the middle of the board, and is the one the next level is about.
  const press = useCallback((id: string) => set({ focus: id, place: null, step: null }), [set]);

  const byId = new Map(insides.map((inside) => [inside.step.id, inside]));
  return (
    <>
      <Reads project={project} wanted={wanted} put={put} />
      {hasBegun && (
        <div className="cv-l-world" style={{ width: layout.width, height: layout.height }}>
          <Wires wires={wires} width={layout.width} height={layout.height} />
          {/* In the order in which they are read: down each feature. */}
          {layout.columns
            .flatMap(({ rows }) => rows.flat())
            .map((id) => (
              <Block
                key={id}
                inside={byId.get(id)!}
                box={layout.blocks.get(id)!}
                isMiddle={focus === id}
                onPress={press}
              />
            ))}
        </div>
      )}
    </>
  );
}
