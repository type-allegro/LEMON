// Only the timeline, large (SPEC.md 8.3): the percentage, the whole time in small and the end above the
// time board, the cards of the requests with their lines to the pieces that wait, and the bar below. It
// puts the parts in their places; places.ts and ways.ts say where those are.
import { useEffect, useState } from "react";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useSize } from "../../lite/work.ts";
import { useScene } from "../../scene/use.ts";
import { useLocal } from "../bench/local.ts";
import { useNews, useRequests, useStopped } from "../bench/Turn.tsx";
import { Board } from "../board/Board.tsx";
import { laidOut, RIGHT } from "../board/laid.ts";
import { Over } from "../board/Over.tsx";
import { seenOf } from "../board/seen.ts";
import { useKnown } from "../board/times.ts";
import { scale as scaleOf } from "../scale.ts";
import { useTimeline } from "../state.ts";
import { Asks, kindOf, useCards, useSeen, type Instead } from "./Asks.tsx";
import { Below } from "./Below.tsx";
import { End, Percentage } from "./Head.tsx";
import { boardOf, OVER, PERCENT, placesOf, riseOf } from "./places.ts";
import { boxesOf, Stems, type Subject } from "./Stems.tsx";
import type { Box } from "./ways.ts";
import "./wide.css";

/** What stands where the cards would, by what counts most: at an earlier moment nothing is asked. */
function useInstead(hasCards: boolean, isAway: boolean): Instead | null {
  const at = useTimeline((chosen) => chosen.at);
  const [stopped] = useStopped();
  const changed = useNews();
  if (at !== null) return { is: "then", at };
  if (hasCards) return null;
  if (isAway) return { is: "away" };
  if (stopped) return { is: "ended", call: stopped.call };
  return changed && { is: "changed", changed };
}

/** The height of the bar (`tl-foot`). */
const BAR = 52;

/** The place of a part of the head with the size it has. */
const boxOf = (place: { x: number; y: number }, size: ReturnType<typeof useSize>): Box[] =>
  size && size.width > 0 ? [{ x: place.x, y: place.y, ...size }] : [];

function Drawn({ width, height }: { width: number; height: number }) {
  const known = useKnown();
  const span = useTimeline((chosen) => chosen.span);
  const from = useTimeline((chosen) => chosen.from);
  const at = useTimeline((chosen) => chosen.at);
  const isProposed = useScene("events", (scene) => scene?.plan?.state === "proposed");
  const { mine, others } = useRequests();
  const waiting = useCards(mine);
  const cards = at === null ? waiting : [];
  const instead = useInstead(waiting.length > 0, known?.isAway ?? false);

  // ---- where the board has now, as the board itself works it out
  const { x } = laidOut([], { width, height, wide: true, byFile: false });
  const seen = known && seenOf(known, span, from);
  const scale = seen && scaleOf(x, Math.max(1, width - x - RIGHT), seen.from, seen.to);
  const now = scale && known ? scale.at(known.now) : width / 2;
  const line = scale && at !== null ? scale.at(at) : now;

  const places = placesOf({
    ...{ width, now, isProposed: isProposed ?? false },
    cards: cards.map(kindOf),
    other: instead && (instead.is === "changed" ? "changed" : "panel"),
  });
  const { asks, over, end, left, isTiny, clear } = places;

  // ---- what the lines go round
  const [asksBox, setAsksBox] = useState<HTMLElement | null>(null);
  const [percentBox, setPercentBox] = useState<HTMLElement | null>(null);
  const [endBox, setEndBox] = useState<HTMLElement | null>(null);
  const { heights, closed, isOpen } = useSeen(asksBox);
  const board = boardOf(closed, height - BAR);
  const endSize = useSize(endBox);
  const keep = [
    ...boxOf(PERCENT, useSize(percentBox)),
    ...boxOf(end, endSize),
    ...(over === null ? [] : [{ ...OVER, width: over }]),
  ];
  const subjects: Subject[] =
    instead?.is === "changed"
      ? [{ is: "changed" }]
      : cards.map(({ id, detail }) =>
          detail.kind === "apply"
            ? null
            : detail.kind === "plan"
              ? { is: "plan" }
              : { is: "request", id },
        );

  return (
    <>
      <div className="tl-wide-view">
        {asks && (
          <Asks
            ref={setAsksBox}
            {...{ requests: mine, instead, width: asks.width }}
            count={Math.max(1, cards.length)}
          />
        )}
        <Percentage ref={setPercentBox} {...{ isTiny, left }} />
        {over !== null && (
          <div className="tl-wide-over" style={{ left: OVER.x, top: OVER.y, width: over }}>
            <Over />
          </div>
        )}
        <End ref={setEndBox} place={end} {...{ isTiny, left }} />
        <div className="tl-wide-board" style={{ top: board }}>
          <Board rise={riseOf(line, board, clear, endSize ? end.x + endSize.width : 0)}>
            {(placed) =>
              known && asks && !isOpen && subjects.length > 0 && at === null ? (
                <Stems
                  {...{ ...placed, subjects, keep, board }}
                  boxes={boxesOf(asks.x, asks.width, heights)}
                  now={known.now}
                  heard={known.heard}
                />
              ) : null
            }
          </Board>
        </div>
      </div>
      <Below isShort={width < 1180} hasCards={cards.length > 0} other={others[0] ?? null} />
    </>
  );
}

export function Wide() {
  useLanguage();
  const [box, setBox] = useState<HTMLElement | null>(null);
  const size = useSize(box);
  // The keys that go from one thing that happened to the next one ask for it (bench/moves.ts).
  const end = useScene("events", (scene) => scene?.end?.at ?? null);
  useEffect(() => useLocal.setState({ end }), [end]);
  return (
    <div className="tl-wide" ref={setBox} role="group" aria-label={t("time.tab.time")}>
      {size && <Drawn {...size} />}
    </div>
  );
}
