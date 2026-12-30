// The bar between the code and the time board (SPEC.md 8.1): the moves of the line of now, the time on
// screen, what a row of the board is, the span and the way to the timeline alone. It is dragged up and
// down to share the height, and a double click gives back what it was at first.
import { useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { names } from "../../base/names.ts";
import { useNow } from "../../base/index.ts";
import { clockTime, KitButton, KitIcon } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { currentMoment } from "../../pro/timeline/moment.ts";
import { useTimeline, type Grouping } from "../state.ts";
import { useMoment } from "./data.ts";
import { before, next, play, stop, toNow, toStart } from "./moves.ts";
import { IconButton } from "./parts.tsx";

/** One press of an arrow key moves the bar so far, with Shift four times as far. */
const STEP = 16;
/** What is pressed or dragged in the bar for itself. */
const OWN = "button, input, [role='slider'], [role='group']";

const GROUPS = [
  { id: "feature", text: "time.features" },
  { id: "agent", text: "time.group.agents" },
  { id: "file", text: "time.files" },
] as const satisfies readonly { id: Grouping; text: string }[];

export interface BarProps {
  /** The height above it, the height of the workbench, and between what it can be moved. */
  top: number;
  height: number;
  least: number;
  most: number;
  zoom: ReactNode;
}

export function Bar({ top, height, least, most, zoom }: BarProps) {
  const at = useMoment();
  const playing = useTimeline((chosen) => chosen.playing);
  const from = useTimeline((chosen) => chosen.from);
  const group = useTimeline((chosen) => chosen.group);
  const { set } = useTimeline.getState();
  const time = useNow(() => clockTime(at ?? currentMoment()));
  const isAway = at !== null || from !== null;

  const share = (to: number) => {
    if (height > 0) set({ split: Math.max(least, Math.min(most, to)) / height });
  };
  const drag = useRef<{ y: number; top: number } | null>(null);
  // The workbench round the bar is a group as well.
  const isOwn = ({ target, currentTarget }: { target: EventTarget; currentTarget: Element }) => {
    const own = (target as Element).closest(OWN);
    return own !== null && currentTarget.contains(own);
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || isOwn(event)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { y: event.clientY, top };
  };
  const move = (event: PointerEvent) => {
    const { current } = drag;
    // A press alone moves nothing: it may be the first of a double click.
    if (current && event.clientY !== current.y) share(current.top + event.clientY - current.y);
  };
  const up = () => (drag.current = null);
  const keys = (event: KeyboardEvent) => {
    const by = STEP * (event.shiftKey ? 4 : 1);
    if (event.key === "ArrowUp") share(top - by);
    else if (event.key === "ArrowDown") share(top + by);
    else if (event.key === "Home") share(least);
    else if (event.key === "End") share(most);
    else if (event.key === "Enter") set({ split: null });
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div
      className="tl-trs"
      data-region=""
      tabIndex={-1}
      role="toolbar"
      aria-label={t("time.bar.moves")}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={(event) => {
        if (!isOwn(event)) set({ split: null });
      }}
    >
      <div
        className="tl-trs-edge"
        role="separator"
        tabIndex={0}
        aria-label={t("time.bar")}
        aria-orientation="horizontal"
        aria-valuenow={Math.round(top)}
        aria-valuetext={t("parts.size", { size: Math.round(top) })}
        aria-valuemin={least}
        aria-valuemax={most}
        onKeyDown={keys}
      />
      <span className="tl-trs-moves">
        <IconButton className="tl-tb" label={t("time.move.start")} onPress={toStart}>
          <KitIcon name="skip-back" size={17} />
        </IconButton>
        <IconButton className="tl-tb" label={t("time.move.before")} onPress={before}>
          <KitIcon name="step-back" size={17} />
        </IconButton>
        <IconButton
          className="tl-tb"
          label={t(playing ? "time.move.stop" : "time.move.play")}
          onPress={playing ? stop : play}
        >
          <KitIcon name={playing ? "pause" : "play"} size={17} />
        </IconButton>
        <IconButton className="tl-tb" label={t("time.move.next")} off={at === null} onPress={next}>
          <KitIcon name="step-forward" size={17} />
        </IconButton>
        <IconButton className="tl-tb" label={t("time.past.back")} off={!isAway} onPress={toNow}>
          <KitIcon name="skip-forward" size={17} />
        </IconButton>
      </span>
      <b className="tl-tcd">{time}</b>
      <KitButton small kind={at === null ? "plain" : "dark"} off={!isAway} onClick={toNow}>
        {t(isAway ? "time.past.back" : "time.move.now")}
      </KitButton>
      <span className="tl-trs-label" aria-hidden="true">
        {t("time.group")}
      </span>
      <span className="tl-seg" role="group" aria-label={t("time.group")}>
        {GROUPS.map(({ id, text }) => (
          <button
            key={id}
            type="button"
            className={names(id === group && "tl-seg-on")}
            aria-pressed={id === group}
            onClick={() => set({ group: id })}
          >
            {t(text)}
          </button>
        ))}
      </span>
      <span className="tl-trs-end">
        {zoom}
        <IconButton className="tl-tb" label={t("time.wide")} onPress={() => set({ wide: true })}>
          <KitIcon name="panel-top-close" size={17} />
        </IconButton>
      </span>
    </div>
  );
}
