import { memo, type Ref } from "react";
import { names } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import type { Axis } from "./calc/index.ts";
import { near } from "./picture.ts";

interface MarkPicture {
  at: number;
  /** From the origin of the picture, as the clips. */
  left: number;
  big: boolean;
  label: string | null;
  day: boolean;
}

/** The marks stand on the ground that moves, so time that passes draws none of them again. */
const Marks = memo(function Marks({ marks }: { marks: readonly MarkPicture[] }) {
  return marks.map(({ at, left, big, label, day }) => (
    <span
      key={at}
      className={names("timeline-mark", big && "timeline-mark-big")}
      style={{ left: `${left.toFixed(2)}px` }}
    >
      {label !== null && <b className={day ? "timeline-day" : undefined}>{label}</b>}
    </span>
  ));
}, near);

/** The axis above the tracks. A press on it brings the line of time there. */
export const Rule = ({
  axis,
  away,
  ref,
}: {
  axis: Axis | null;
  away: number;
  ref: Ref<HTMLDivElement>;
}) => (
  <div ref={ref} className="timeline-rule" data-axis="" aria-hidden="true">
    <div className="timeline-ground">
      {axis && (
        <Marks
          marks={axis.marks.map(({ at, x, big, label, day }) => ({
            ...{ at, big, label, day },
            left: x + away,
          }))}
        />
      )}
    </div>
  </div>
);

export interface LineProps {
  axis: Axis;
  width: number;
  now: number;
  /** The earlier time that is shown, null for now. */
  at: number | null;
  /** The oldest event that is known. */
  first: number;
}

/** The line of now, or of the earlier time that is shown. */
export function Line({ axis: { head }, width, now, at, first }: LineProps) {
  if (head.x < 0 || head.x > width) return null;
  return (
    <div className="timeline-line" data-line="" style={{ left: head.x }}>
      <div
        role="slider"
        tabIndex={0}
        className="timeline-line-time"
        aria-label={t("timeline.line")}
        aria-orientation="horizontal"
        aria-valuemin={Math.min(first, at ?? now)}
        aria-valuemax={now}
        aria-valuenow={at ?? now}
        aria-valuetext={t(at === null ? "timeline.line.live" : "timeline.line.past", {
          time: head.label,
        })}
        // At either edge its time stands beside the line, so that it is not cut.
        style={{ translate: `calc(-50% + ${head.middle - head.x}px)` }}
      >
        {head.label}
      </div>
    </div>
  );
}
