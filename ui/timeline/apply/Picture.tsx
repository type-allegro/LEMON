// The features of the result along the time of the plan, and how they run into the line of main
// (SPEC.md 8.10).
import type { CSSProperties } from "react";
import type { Tool } from "../../../shared/journal.ts";
import type { CallId } from "../../../shared/app.ts";
import { Cut, tip } from "../../base/Tooltip.tsx";
import { names } from "../../base/names.ts";
import { REST, shortNames, type Group } from "../../canvas/apply/calc.ts";
import type { Size } from "../../canvas/apply/size.ts";
import { Tick } from "../../canvas/apply/Tick.tsx";
import type { Applying } from "../../canvas/apply/use.ts";
import { rounded } from "../../canvas/apply/wires.ts";
import { agentName, clockTime, Lines, StateMark } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useData } from "../../state/data.ts";
import { useClips, useScene } from "../../scene/use.ts";
import type { SceneClip } from "../../scene/clips.ts";
import {
  BEAT,
  beatsOf,
  CLIP,
  earlierAt,
  rowsIn,
  scaleOf,
  stretchesOf,
  ticksOf,
  WAVE,
  waveOf,
  type Stretch,
} from "./calc.ts";

/** The left edge of the rows, and of the line of main. */
const SIDE = 24;
/** Right of the last moment, where the lines go down. */
const JOIN = 12;
/** From here on the names of the rows have more room. */
const WIDE = 1180;
/** So many names stand below a clip; the line ends with dots before that. */
const NAMED = 60;

const NO_CLIPS: readonly SceneClip[] = [];

/** The clips of each group: those of its feature, or the work of the Run on no step of the plan. */
function useWork(view: Applying, from: number, end: number): Map<string, Stretch[]> {
  const done = useClips()?.done ?? NO_CLIPS;
  const calls = useData((data) => data.calls);
  const agents = new Map<CallId, Tool>(calls.map(({ id, agent }) => [id, agent]));
  const { run } = view.request.detail;
  const own = new Set(calls.flatMap((call) => (call.run === run ? [call.id] : [])));
  return new Map(
    view.groups.map(({ id }) => {
      const clips = done.filter(({ feature, call }) =>
        id === REST ? feature === null && own.has(call) : feature === id,
      );
      return [id, stretchesOf(clips, agents, from, end)];
    }),
  );
}

interface ClipProps {
  stretch: Stretch;
  style: CSSProperties & { width: number };
  /** The bars of its wave, and the highest one of the picture. */
  beats: readonly number[];
  most: number;
}

const Clip = ({ stretch, style, beats, most }: ClipProps) => (
  <div
    className={names("tl-apply-clip", `kit-of-${stretch.agents[0] ?? "me"}`)}
    style={style}
    {...tip(
      [
        stretch.agents.map((agent) => agentName(agent, true)).join(", "),
        `${clockTime(stretch.from)}–${clockTime(stretch.to)}`,
      ]
        .filter(Boolean)
        .join(", "),
    )}
  >
    {beats.length > 0 && (
      <svg width={beats.length * BEAT} height={WAVE} aria-hidden="true">
        <path d={waveOf(beats, most)} />
      </svg>
    )}
  </div>
);

export interface PictureProps {
  view: Applying;
  size: Size;
  /** The height of the bar of the request below it. */
  bar: number;
  /** The boxes before the features are shown. */
  isPicking: boolean;
}

export function Picture({ view, size, bar, isPicking }: PictureProps) {
  const { groups, request, earlier, applied, branch, project } = view;
  const created = useScene("events", (scene) => scene?.plan?.created ?? null);
  const end = request.at;
  const from = Math.min(created ?? view.began ?? end, end);
  const work = useWork(view, from, end);

  const isWide = size.width >= WIDE;
  const x = isWide ? 214 : 170;
  const time = scaleOf(x, size.width, from, end);
  const rows = rowsIn(size.height, groups.length, !isWide, bar);
  const line = rows.main + SIDE;
  const last = time.at(end);
  const join = last + JOIN;

  const widthOf = (stretch: Stretch) =>
    Math.max(2, (stretch.to - stretch.from) * (time.perMinute / 60_000) - 2);
  const beats = new Map(
    [...work.values()]
      .flat()
      .map((one) => [one, beatsOf(one, Math.floor((widthOf(one) - 8) / BEAT))]),
  );
  const most = Math.max(1, ...[...beats.values()].flat());

  const row = (group: Group, i: number) => {
    const { id, name, files } = group;
    const isOn = view.isOn(id);
    const y = rows.at(i);
    const own = work.get(id) ?? [];
    const begin = own[0] ? time.at(own[0].from) : x;
    return (
      <li key={id}>
        <div className="tl-apply-name" style={{ top: y, left: SIDE, width: x - 40 }}>
          <div>
            {isPicking && applied === null && (
              <Tick
                className="tl-apply-tick"
                name={name}
                on={isOn}
                off={!view.canChoose}
                onChange={(on) => view.choose(id, on)}
              />
            )}
            {applied !== null && isOn && <StateMark state="done" />}
            <Cut>{name}</Cut>
          </div>
          <Lines added={group.added} removed={group.removed} />
        </div>
        <div className={names(!isOn && "tl-apply-off")}>
          {own.map((stretch) => (
            <Clip
              key={stretch.from}
              stretch={stretch}
              beats={beats.get(stretch) ?? []}
              most={most}
              style={{ top: y, left: time.at(stretch.from), width: widthOf(stretch) }}
            />
          ))}
        </div>
        <p
          className="tl-apply-files"
          style={{ top: y + CLIP + 4, left: begin, maxWidth: Math.max(60, last - begin - 30) }}
        >
          <Cut>
            {shortNames(files.map(({ path }) => path))
              .slice(0, NAMED)
              .join(", ")}
          </Cut>
        </p>
      </li>
    );
  };

  return (
    <div className="tl-apply-picture" style={{ minHeight: rows.height }}>
      <div className="tl-apply-ruler" aria-hidden="true">
        {ticksOf(time).map((at) => (
          <time key={at} style={{ left: time.at(at) }}>
            {clockTime(at)}
          </time>
        ))}
      </div>
      <ul aria-label={t("apply.page.features")}>{groups.map(row)}</ul>
      <svg className="tl-apply-wires" width={size.width} height={rows.height} aria-hidden="true">
        {groups.map(({ id }, i) => {
          if (!view.isOn(id)) return null;
          const y = rows.at(i) + CLIP / 2;
          const stop = work.get(id)?.at(-1)?.to;
          const start = stop === undefined ? x : time.at(stop);
          return (
            <path
              key={id}
              className={applied ? "tl-apply-wire-done" : undefined}
              d={rounded(
                [
                  [start, y],
                  [join, y],
                  [join, line],
                ],
                14,
              )}
            />
          );
        })}
        <path className="tl-apply-line" d={`M${x} ${line}H${size.width - SIDE}`} />
        <circle
          className={applied ? "tl-apply-point tl-apply-point-done" : "tl-apply-point"}
          cx={join}
          cy={line}
          r="11"
        />
      </svg>
      <div className="tl-apply-name" style={{ top: line - CLIP / 2, left: SIDE, width: x - 40 }}>
        <Cut>{branch ?? project}</Cut>
      </div>
      <ul
        aria-label={
          branch === null ? t("apply.page.line.project") : t("apply.page.line", { branch })
        }
      >
        {earlier.map(({ task, at, name, who }, i) => {
          const told = [name, who && agentName(who, true)].filter(Boolean).join(", ");
          return (
            <li
              key={`${task} ${at}`}
              className="tl-apply-before"
              style={{ top: line, left: earlierAt(time, i) }}
              {...tip(told)}
            >
              <i />
              <span className="ui-unseen">{told}</span>
              <time>{clockTime(at)}</time>
            </li>
          );
        })}
      </ul>
      <time className="tl-apply-end" style={{ top: line, left: join }}>
        {clockTime(applied?.at ?? end)}
      </time>
    </div>
  );
}
