// The bar below the large timeline (SPEC.md 8.3): the conversation the window follows, the way back to
// the workbench and to now, the word that the files went back, the oldest request of another project,
// and the zoom with `Show all`. A request of a project that only a paired computer has opens its card
// above its line here (docs/canvas-timeline.md section 15.1).
import { useMemo, useRef } from "react";
import type { AppRequest } from "../../../shared/app.ts";
import { isEscape } from "../../base/Field.tsx";
import { names } from "../../base/names.ts";
import { Cut, tip } from "../../base/Tooltip.tsx";
import { act } from "../../bridge.ts";
import { useOutside } from "../../canvas/outside.ts";
import { Elsewhere, type Pressed } from "../../cards/elsewhere.tsx";
import { aloneOf } from "../../cards/order.ts";
import { useTitle } from "../../cards/parts.tsx";
import { AgentMark, agentName, clockTime, KitButton, KitIcon } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { currentMoment } from "../../pro/timeline/moment.ts";
import { rowsOf } from "../../common/calling/rows.ts";
import { followedOf, unfollowedOf } from "../../scene/followed.ts";
import { Controls, LimitMark, standingOf } from "../../say/index.ts";
import { openSettings } from "../../settings/page.ts";
import { useData } from "../../state/data.ts";
import { useHostReady, useShell } from "../../state/shell.ts";
import { whereIs } from "../../state/keyed.ts";
import { useView } from "../../state/view.ts";
import { isAway, useConnected, useFrom, usePlace, Where, whereText } from "../../where/index.ts";
import { toNow } from "../bench/moves.ts";
import { useRequests, Went } from "../bench/Turn.tsx";
import { Zoom } from "../board/Zoom.tsx";
import { useTimeline } from "../state.ts";

/** In the words of the pill of the canvas. `isShort`: only the name of the agent. */
function Follow({ isShort }: { isShort: boolean }) {
  const project = useView((view) => view.project);
  const calls = useData((data) => data.calls);
  const own = useMemo(() => calls.filter((one) => one.project === project), [calls, project]);
  const call = useMemo(() => followedOf(own), [own]);
  const place = usePlace(call?.id ?? null);
  // The way to the settings stands there while no agent is connected (SPEC.md 7.1).
  const isAlone = useShell((shell) => rowsOf(shell.agents).length === 0);
  if (!call)
    return (
      <>
        <b>{t(`canvas.follow.${unfollowedOf(own)}`)}</b>
        {isAlone && (
          <KitButton small onClick={() => openSettings("agents")}>
            {t("canvas.empty.connect")}
          </KitButton>
        )}
      </>
    );
  const agent = agentName(call.agent, true);
  const time = call.ended && clockTime(call.ended.at);
  const says = time
    ? isShort
      ? t("canvas.end.at", { time })
      : t("canvas.follow.ended", { agent, time })
    : isShort
      ? agent
      : t("canvas.follow.on", { agent });
  return (
    <>
      <span className={names("tl-wide-follow", isAway(place) && "where-off")}>
        <AgentMark agent={call.agent} size={16} named />
        <b>{says}</b>
        <Where place={place} />
      </span>
      {standingOf(call) === "limit" && <LimitMark />}
      {call.ended && <Controls call={call} look="timeline" small />}
    </>
  );
}

/** `canTry`: no card says that the host is away, so it is said here in full, with the way to it. */
const Silent = ({ canTry }: { canTry: boolean }) => (
  <>
    <span className="tl-wide-follow">
      <KitIcon name="unplug" size={16} />
      <b>
        {canTry
          ? t("side.away", { at: currentMoment() })
          : t("canvas.follow.noNews", { time: clockTime(currentMoment()) })}
      </b>
    </span>
    {canTry && (
      <KitButton small onClick={() => void act({ do: "start" })}>
        {t("side.away.now")}
      </KitButton>
    )}
  </>
);

function OtherLine({
  request,
  line: { press, ref, isOpen },
}: {
  request: AppRequest;
  line: Pressed;
}) {
  const title = useTitle(request);
  const { name, isThere, place } = useFrom(request);
  const from = isThere ? name : t("card.from", { project: name });
  const inside = (
    <>
      <i />
      {!isThere && <Where place={place} />}
      <Cut>{`${from}, ${title}`}</Cut>
    </>
  );
  if (press === null)
    return (
      <span className="tl-wide-other where-off" {...(place && tip(whereText(place)))}>
        {inside}
      </span>
    );
  return (
    <KitButton
      ref={ref}
      small
      className="tl-wide-other"
      aria-expanded={isThere ? isOpen : undefined}
      onClick={press}
    >
      {inside}
    </KitButton>
  );
}

const close = () => useView.getState().openRequest(null);

/** Its card stands above the line, and goes with Escape and with a press outside. */
function OtherThere({ request }: { request: AppRequest }) {
  const box = useRef<HTMLDivElement>(null);
  const isOpen = useView((view) => view.request === request.id);
  useOutside(isOpen ? (target) => box.current?.contains(target) ?? false : null, close);
  return (
    <div
      ref={box}
      className="tl-wide-there"
      onKeyDown={(event) => {
        if (!isOpen || !isEscape(event) || event.defaultPrevented) return;
        event.preventDefault();
        box.current?.querySelector<HTMLElement>(".tl-wide-other")?.focus();
        close();
      }}
    >
      <Elsewhere request={request} look="timeline" isBeside>
        {(line) => <OtherLine {...{ request, line }} />}
      </Elsewhere>
    </div>
  );
}

/**
 * A request of another project: a press shows that project with it. The oldest is that of a computer
 * that is connected, as long as there is one, and one whose card is open stays.
 */
function Other({ oldest }: { oldest: AppRequest }) {
  const { others } = useRequests();
  const open = useView((view) => (whereIs(view.request) ? view.request : null));
  const request = aloneOf(others, useConnected(others), open) ?? oldest;
  const { isThere } = useFrom(request);
  if (isThere) return <OtherThere key={request.id} request={request} />;
  return (
    <Elsewhere request={request} look="timeline">
      {(line) => <OtherLine {...{ request, line }} />}
    </Elsewhere>
  );
}

export interface BelowProps {
  isShort: boolean;
  /** The cards take the place in which it is said that the host is away. */
  hasCards: boolean;
  other: AppRequest | null;
}

export function Below({ isShort, hasCards, other }: BelowProps) {
  useLanguage();
  const isReady = useHostReady();
  const isPast = useTimeline((chosen) => chosen.at !== null);
  const isMoved = useTimeline((chosen) => chosen.from !== null);
  return (
    <footer className="tl-foot tl-wide-foot" data-region="" tabIndex={-1}>
      {isReady ? <Follow isShort={isShort} /> : <Silent canTry={hasCards || isPast} />}
      <KitButton small onClick={() => useTimeline.getState().set({ wide: false })}>
        <KitIcon name="panel-top" size={15} />
        {t("time.wide.back")}
      </KitButton>
      {(isPast || isMoved) && (
        <KitButton small kind={isPast ? "dark" : "plain"} onClick={toNow}>
          {t("time.past.back")}
        </KitButton>
      )}
      <Went />
      {other && <Other oldest={other} />}
      <span className="tl-foot-end">
        <Zoom />
      </span>
    </footer>
  );
}
