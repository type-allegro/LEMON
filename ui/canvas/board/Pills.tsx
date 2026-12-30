// The two pills at the lower edge of the board (SPEC.md 7.1 of the reference): the level of the zoom,
// and the conversation that is followed.
import type { ReactNode, Ref } from "react";
import type { Call } from "../../../shared/app.ts";
import { AgentMark, agentName } from "../../kit/AgentMark.tsx";
import { KitIcon } from "../../kit/KitIcon.tsx";
import { clockTime } from "../../kit/time.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { rowsOf } from "../../common/calling/rows.ts";
import { deedsOf, isInLemon, Marks, standingOf, useControl } from "../../say/index.ts";
import { MINUTE } from "../../scene/forecast.ts";
import { useScene } from "../../scene/use.ts";
import { openSettings } from "../../settings/page.ts";
import { useHostReady, useShell } from "../../state/shell.ts";
import { isAway, usePlace } from "../../where/index.ts";
import type { Level } from "../state.ts";
import { FOLLOW, useFit } from "./fit.ts";

export interface LevelsProps {
  level: Level;
  /** Null where there is no further level. */
  onSmaller: (() => void) | null;
  onLarger: (() => void) | null;
  onFit: () => void;
  /** The board measures it: the pill beside it begins behind its words. */
  ref?: Ref<HTMLDivElement>;
}

export function Levels({ level, onSmaller, onLarger, onFit, ref }: LevelsProps) {
  useLanguage();
  return (
    <div ref={ref} className="cv-pill cv-levels">
      <button
        type="button"
        aria-label={t("canvas.zoom.out")}
        disabled={!onSmaller}
        onClick={onSmaller ?? undefined}
      >
        <KitIcon name="minus" />
      </button>
      <b aria-live="polite">{level}%</b>
      <button
        type="button"
        aria-label={t("canvas.zoom.in")}
        disabled={!onLarger}
        onClick={onLarger ?? undefined}
      >
        <KitIcon name="plus" />
      </button>
      <i />
      <button type="button" onClick={onFit}>
        <KitIcon name="maximize" size={15} />
        {t("canvas.zoom.fit")}
      </button>
    </div>
  );
}

export interface FollowProps {
  left: number;
  /** That of the board. */
  width: number;
  /** Below a plan of five features or more, which has this pill once its conversation ended. */
  isLarge?: boolean;
  /** The conversation it names. */
  call: Call | null;
  /** The way to the message bar. */
  message: ReactNode;
}

export function Follow({ left, width, isLarge = false, call, message }: FollowProps) {
  useLanguage();
  // The way to the settings stands there while no agent is connected (SPEC.md 7.1).
  const isAlone = useShell((shell) => rowsOf(shell.agents).length === 0);
  const isReady = useHostReady();
  const at = useScene("waits", (scene) =>
    isReady || !scene ? null : Math.floor(scene.at / MINUTE) * MINUTE,
  );
  // Work that was started in the app has no conversation of a terminal.
  const isCalled = call?.origin === "called";

  const place = usePlace(call?.id ?? null);
  // Nothing more is to come of a conversation that ended, whether the host is there or not.
  const isMap = isLarge && call?.ended != null;
  /** Since when there is no news of it: its paired computer is away, or the host of this one. */
  const silent = at ?? (isAway(place) && !call?.ended ? place!.away : null);
  const isUnplugged = silent !== null && !isMap;

  const says = (isShort: boolean) => {
    if (isMap) return t("canvas.big.ended");
    if (silent !== null) return t("canvas.follow.noNews", { time: clockTime(silent) });
    if (!call) return t("canvas.follow.none");
    if (!isCalled) return t("canvas.follow.app");
    const agent = agentName(call.agent, true);
    if (!call.ended) return isShort ? agent : t("canvas.follow.on", { agent });
    const time = clockTime(call.ended.at);
    return isShort ? t("canvas.end.at", { time }) : t("canvas.follow.ended", { agent, time });
  };
  const has =
    call && [call.id, standingOf(call), isInLemon(call), deedsOf(call), place?.name].join();
  const { words, pill } = useFit(FOLLOW, width, left, `${says(false)} ${has}`);
  return (
    <div className="cv-pill cv-follow" {...pill}>
      {isUnplugged ? (
        <KitIcon name="unplug" />
      ) : (
        isCalled && <AgentMark agent={call.agent} size={16} named />
      )}
      {words !== "none" && <span>{says(words === "short" || width < 800)}</span>}
      {/* The marks begin with the name of its computer, where it is on a paired one. */}
      {call && <Marks call={call} />}
      {!call && isAlone && (
        <button type="button" onClick={() => openSettings("agents")}>
          {t("canvas.empty.connect")}
        </button>
      )}
      {isCalled && <GoOn key={call.id} call={call} />}
      {message}
    </div>
  );
}

/** Opens a conversation that ended again, in LEMON. */
export function GoOn({ call }: { call: Call }) {
  const { deeds, off, refused, press } = useControl(call);
  if (!deeds.includes("goOn")) return null;
  return (
    <>
      <button type="button" className="cv-go-on" disabled={off} onClick={() => void press("goOn")}>
        <KitIcon name="play" size={13} />
        {t("say.goOn")}
      </button>
      {refused !== null && (
        <p className="cv-pill-refused" role="alert">
          {refused}
        </p>
      )}
    </>
  );
}
