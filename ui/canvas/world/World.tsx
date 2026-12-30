// The plan at 100 % (docs/canvas-timeline.md section 12): the blocks in their columns, the lines
// between them and the cursors of the agents. Its element is as large as the plan it draws; the board
// moves it.
import { useCallback, useMemo, useState } from "react";
import { agentName } from "../../kit/AgentMark.tsx";
import { clockTime } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import type { Scene } from "../../scene/types.ts";
import { useScene } from "../../scene/use.ts";
import { useData, useProject } from "../../state/data.ts";
import { useHostReady } from "../../state/shell.ts";
import { isAway as isPlaceAway } from "../../where/index.ts";
import { useSeenUntil } from "../side/news.ts";
import { useCanvas } from "../state.ts";
import { Cursor, EndBlock, Head, PlanBlock, StepBlock } from "./Block.tsx";
import { cursorsOf } from "./cursors.ts";
import { lastOf, useDeeds, useWaits } from "./deeds.ts";
import { useGoal } from "./goal.ts";
import { heightOfLines, isNarrow, layoutOf, roomOfLine, type Standing } from "./layout.ts";
import { letters, useLetters } from "./letters.ts";
import { wantedOf, type Preview } from "./preview.ts";
import { Reads } from "./Reads.tsx";
import { conflictOf, fitting, heldBy, linesOf, shownOf, type Shown } from "./shown.ts";
import { Wires } from "./Wires.tsx";
import { wiresOf } from "./paths.ts";
import "./world.css";

/** What two answers that are asked about take in a block, with the example and without one. */
const ANSWERS = { withInput: 40, alone: 16, another: 23 };

export function World() {
  const project = useProject();
  const waits = useWaits(project?.id ?? null);
  const shown = useScene(
    "waits",
    useCallback((scene: Scene | null) => shownOf(scene, waits), [waits]),
  );
  const isReady = useLetters();
  // Before the letters are there the blocks would stand elsewhere for a moment.
  return project && shown && isReady ? (
    <Drawn key={project.id} project={project.id} name={project.name} shown={shown} />
  ) : null;
}

function Drawn({ project, name, shown }: { project: string; name: string; shown: Shown }) {
  useLanguage();
  const { plan, changed, count, features, steps, calls, requests, minutes } = shown;
  const branch = useProject()?.branch ?? null;
  const every = useData((data) => data.calls);
  const isAway = !useHostReady();
  const goal = useGoal();
  const deeds = useDeeds(project);
  const last = useMemo(() => lastOf(deeds), [deeds]);
  const chosen = useCanvas((canvas) => canvas.step);
  // A change the person said they saw marks its new steps no more (SPEC.md chapter 5).
  const seen = useSeenUntil();
  const hot = useCanvas((canvas) => canvas.hot ?? canvas.wide);
  const set = useCanvas((canvas) => canvas.set);
  const [world, setWorld] = useState<HTMLElement | null>(null);

  const [previews, setPreviews] = useState<ReadonlyMap<string, Preview | null>>(() => new Map());
  const put = useCallback(
    (step: string, preview: Preview | null) =>
      setPreviews((before) => new Map(before).set(step, preview)),
    [],
  );
  const wanted = useMemo(
    () =>
      steps.flatMap((step) => {
        // Two answers that are asked about are what such a step shows.
        const asked = requests.find(({ id }) => id === step.request);
        return conflictOf(asked) ? [] : (wantedOf(step, last.get(step.id), every) ?? []);
      }),
    [steps, last, every, requests],
  );

  const conflicts = useMemo(
    () =>
      new Map(
        steps.flatMap(({ id, look, request }) => {
          const own =
            look === "waiting" ? conflictOf(requests.find((one) => one.id === request)) : null;
          return own ? [[id, own] as const] : [];
        }),
      ),
    [steps, requests],
  );
  /** The preview of each block that has one. One of an earlier work at a step is not shown. */
  const pictures = useMemo(
    () => new Map(wanted.flatMap(({ step }) => [[step, previews.get(step) ?? null] as const])),
    [wanted, previews],
  );
  const layout = useMemo(() => {
    const standing = steps.map((step): Standing => {
      const conflict = conflicts.get(step.id);
      if (!conflict)
        return {
          ...{ ...step, showsNarrow: 0 },
          shows: heightOfLines(pictures.get(step.id)?.lines.length ?? 0),
        };
      const shows = conflict.input === null ? ANSWERS.alone : ANSWERS.withInput;
      // In a narrow block the answers stand below each other.
      return {
        ...{ ...step, shows },
        showsNarrow: shows + ANSWERS.another * (conflict.answers.length - 1),
      };
    });
    return layoutOf(features, standing, letters);
  }, [features, steps, conflicts, pictures]);

  // Of a computer that is away nothing waits for the person, so nothing is marked for its request.
  const isMute = steps.some((one) => one.request === hot && isPlaceAway(one.place ?? null));
  const held = useMemo(() => heldBy(requests, isMute ? null : hot), [requests, hot, isMute]);
  const isDone = goal?.look === "done" || goal?.look === "waiting";
  const wires = useMemo(
    () => wiresOf(layout, steps, { isDone, held }),
    [layout, steps, isDone, held],
  );
  const cursors = useMemo(
    () => (isAway ? [] : cursorsOf(calls, steps, deeds, layout, new Set(conflicts.keys()))),
    [isAway, calls, steps, deeds, layout, conflicts],
  );

  // The step that was pressed last is the one the next level is about, also after its card closed.
  const press = useCallback(
    (id: string) => set({ step: useCanvas.getState().step === id ? null : id, focus: id }),
    [set],
  );
  const open = useCallback(
    (request: string) => set({ page: { kind: "apply", request }, step: null }),
    [set],
  );
  const says =
    plan.state === "proposed"
      ? t("canvas.plan.arrived", { time: clockTime(plan.created), count })
      : changed !== null
        ? t("canvas.plan.changed", { time: clockTime(changed), count })
        : t("canvas.plan.started", { time: clockTime(plan.created), count });

  const byId = new Map(steps.map((step) => [step.id, step]));
  return (
    <div ref={setWorld} className="cv-world" style={{ width: layout.width, height: layout.height }}>
      <Reads
        {...{ project, world, put }}
        steps={steps.map(({ id }) => id).join(" ")}
        wanted={wanted.filter(({ step }) => !isNarrow(layout.blocks.get(step)!.w))}
      />
      <Wires wires={wires} width={layout.width} height={layout.height} />
      <PlanBlock title={plan.title} line={says} box={layout.plan} />
      {layout.columns.map((column) => {
        const feature = features.find(({ id }) => id === column.feature)!;
        return (
          <Head
            key={`feature ${feature.id}`}
            {...{ id: feature.id, name: feature.name, percent: feature.percent, box: column }}
          />
        );
      })}
      {/* In the order in which they are read: down each feature. */}
      {layout.columns
        .flatMap(({ rows }) => rows.flat())
        .map((id) => {
          const step = byId.get(id)!;
          const box = layout.blocks.get(id)!;
          const request = requests.find((one) => one.id === step.request)?.request ?? null;
          const lines = linesOf(step, minutes[id], last.get(id), request, branch);
          const waits = step.look === "waiting";
          const place = step.place ?? null;
          const room = roomOfLine(
            ...([step.look, box.w, step.agents.length, place && letters.line(place.name)] as const),
          );
          return (
            <StepBlock
              key={id}
              {...{ id, box, name: step.name, look: step.look, agents: step.agents }}
              undone={step.undone}
              limit={step.limit}
              line={fitting(lines, room, letters.line)}
              part={step.look === "doing" ? step.part : null}
              number={waits ? step.number : null}
              waited={waits ? (minutes[id] ?? null) : null}
              conflict={conflicts.get(id) ?? null}
              preview={isNarrow(box.w) ? null : (pictures.get(id) ?? null)}
              isNew={step.came?.isNew === true && step.came.at > seen}
              isChosen={chosen === id}
              isHeld={held.has(id)}
              {...{ isAway, place }}
              onPress={press}
            />
          );
        })}
      {goal && <EndBlock name={name} goal={goal} box={layout.end} onOpen={open} />}
      {cursors.map(({ call, agent, ...at }) => (
        <Cursor key={call} agent={agent} name={agentName(agent)} {...at} />
      ))}
    </div>
  );
}
