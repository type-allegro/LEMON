// The rows of the two agents on one line of time: what each did, how long it took and when it was
// done, the line of now, and the stems that lead from the rows to the cards.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Tool } from "../../../shared/journal.ts";
import { Cut, lasted, names } from "../../base/index.ts";
import { whoOf } from "../../canvas/two/use.ts";
import { AgentMark, clockTime } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import type { Part, SceneClip } from "../../scene/clips.ts";
import { scale, type Scale } from "../scale.ts";
import { mostLines, spanOf, ticksOf, waveOf } from "./lay.ts";
import type { RowWork, Work } from "./work.ts";

/** `31분, 14:23`: what is known of both. */
export const doneText = ({ took, ended }: Pick<RowWork, "took" | "ended">): string =>
  [took !== null && lasted(took), ended !== null && clockTime(ended)].filter(Boolean).join(", ");

/** When the agents began, for the bar below. */
export function Began({ rows }: { rows: readonly RowWork[] }) {
  const known = rows.flatMap(({ side, began }) =>
    began === null ? [] : [{ who: whoOf(side), time: clockTime(began) }],
  );
  if (known.length === 0) return null;
  const [first] = known;
  const isAll = known.length === 2 && known.every(({ time }) => time === first!.time);
  return (
    <b className="ui-cut" data-tip-cut="">
      {isAll
        ? t("two.began.both", { time: first!.time })
        : known.map(({ who, time }) => t("two.began", { agent: who, time })).join(", ")}
    </b>
  );
}

/** The pattern begins below the name of the step and ends above the edge (SPEC.md 8.2). */
const WAVE = { top: 25, height: 97 };
/** Between the patterns of two parts. */
const APART = 3;
/** Labels this near to now would stand under its own. */
const NEAR = 54;

function Pattern({ part, line, left, most }: { part: Part; most: number } & Placed) {
  const from = line.at(part.from) - left;
  const width = line.at(part.to ?? line.to) - left - from - APART;
  if (width < 1) return null;
  const style = { left: from, top: WAVE.top, width, height: WAVE.height };
  if (part.kind === "check" && part.ok === false) return <i className="tl-two-bad" style={style} />;
  const { d, weight, round } = waveOf(part, width, WAVE.height, most);
  return (
    <svg style={style} width={width} height={WAVE.height}>
      <path d={d} strokeWidth={weight} strokeLinecap={round ? "round" : "butt"} />
    </svg>
  );
}
interface Placed {
  line: Scale;
  /** Where the clip begins, in px. */
  left: number;
}

/** What an agent did on a step without a pause. */
function Clip({
  clip,
  line,
  most,
  agent,
  name,
}: {
  clip: SceneClip;
  line: Scale;
  most: number;
  agent: Tool;
  /** Its step; null for work on no step of the plan. */
  name: string | null;
}) {
  const left = Math.max(0, line.at(clip.from));
  const to = clip.to ?? line.to;
  const times = { from: clockTime(clip.from), to: clockTime(to) };
  return (
    <div
      className={names("tl-two-clip", `kit-of-${agent}`)}
      style={{ left, width: Math.max(4, line.at(to) - left - 2) }}
      role="img"
      aria-label={name === null ? t("two.work.none", times) : t("two.work", { name, ...times })}
    >
      <b>
        <AgentMark agent={agent} size={13} mono named />
        {name !== null && <Cut>{name}</Cut>}
      </b>
      {clip.parts.map((part, i) => (
        <Pattern key={i} {...{ part, line, left, most }} />
      ))}
    </div>
  );
}

/** The width of the line, which the patterns are drawn for. */
function useWidth() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const { current } = box;
    if (!current) return;
    const look = () => setWidth(current.clientWidth);
    look();
    const watch = new ResizeObserver(look);
    watch.observe(current);
    return () => watch.disconnect();
  }, []);
  return [box, width] as const;
}

export function Rows({ work }: { work: Work }) {
  const { rows, now, planned, steps, agents } = work;
  const [box, width] = useWidth();
  const began = Math.min(now, ...rows.flatMap((row) => row.began ?? []));
  const line = useMemo(() => {
    const { from, to } = spanOf(began, now, planned);
    return scale(0, Math.max(1, width), from, to);
  }, [began, now, planned, width]);
  const most = mostLines(rows.flatMap(({ clips }) => clips.flatMap(({ parts }) => parts)));
  const ticks = width > 0 ? ticksOf(line) : [];
  return (
    <div className="tl-two-rows">
      <div ref={box} className="tl-two-line" aria-hidden="true">
        {ticks.map((at) => (
          <i key={at} style={{ left: line.at(at) }}>
            {width - line.at(at) > NEAR && <span>{clockTime(at)}</span>}
          </i>
        ))}
        <em>
          <time>{clockTime(now)}</time>
        </em>
      </div>
      {rows.map(({ side, clips, ...done }) => (
        <section key={side.agent} aria-label={whoOf(side)}>
          <p>
            <b>{whoOf(side)}</b>
            <span>{doneText(done)}</span>
          </p>
          <div>
            {width > 0 &&
              clips.map((clip) => (
                <Clip
                  key={clip.id}
                  {...{ clip, line, most }}
                  agent={agents[clip.call] ?? side.tools[0]!}
                  name={clip.step === null ? null : (steps[clip.step] ?? null)}
                />
              ))}
          </div>
          <i className="tl-two-stem" aria-hidden="true" />
        </section>
      ))}
    </div>
  );
}
