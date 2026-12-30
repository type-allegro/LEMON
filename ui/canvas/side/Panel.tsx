// The panel at the right of the plan (docs/canvas-timeline.md section 12, SPEC.md 7.2): from the top what
// went wrong, the requests, the last change of the plan and the requests of the other projects. It
// folds to a handle at its place, and it is not there when it has nothing to show.
import { useEffect, useRef } from "react";
import { focusWhenMade } from "../../common/asks/focus.ts";
import { names, Region } from "../../base/index.ts";
import { Cards } from "../../cards/index.tsx";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useCommand, useOffered } from "../../state/keys.ts";
import { useView } from "../../state/view.ts";
import { useConnected } from "../../where/index.ts";
import { useCanvas } from "../state.ts";
import { Changed } from "./Changed.tsx";
import { Head, Tool, Turns } from "./Head.tsx";
import { Others } from "./Others.tsx";
import { Trouble } from "./Trouble.tsx";
import { useBeside, useTurns, type Beside } from "./use.ts";
import "../../kit/tokens.css";
import "./side.css";

/** What the panel is about: the first of these it has. */
function titleOf({ mine, away, ended, changed }: Beside): string {
  if (mine.length > 0) return t("side.waiting");
  if (away || ended) return t("side.trouble");
  if (changed) return t("side.changed");
  return t("side.others");
}

/** The request under the pointer: the board marks the steps it holds. */
const point = (hot: string | null) => {
  if (useCanvas.getState().hot !== hot) useCanvas.getState().set({ hot });
};
const requestAt = (target: EventTarget): string | null =>
  target instanceof Element
    ? (target.closest<HTMLElement>("[data-request]")?.dataset.request ?? null)
    : null;

/** The cards of the project on screen. One of them can stand alone, with all that is known of it. */
function Requests({ mine, wide }: { mine: Beside["mine"]; wide: boolean }) {
  useEffect(() => () => point(null), [mine]);
  return (
    <div
      className="cv-requests"
      onPointerOver={({ target }) => point(requestAt(target))}
      onPointerLeave={() => point(null)}
    >
      <Cards requests={mine} look="canvas" wide={wide} />
    </div>
  );
}

export function Panel() {
  useLanguage();
  const beside = useBeside();
  const { mine, others, away, ended, changed } = beside;
  const unfolded = useCanvas((chosen) => chosen.panel);
  const { set } = useCanvas.getState();

  // The wide request is the one that is open, also after it was opened from somewhere else.
  const wideOf = useCanvas((chosen) => chosen.wide);
  const { all, open: opened, turn, place, count: waiting } = useTurns(mine);
  const open = opened?.id ?? null;
  const isWide =
    unfolded && wideOf !== null && open !== null && mine.some(({ id }) => id === wideOf);
  useEffect(() => {
    if (wideOf !== null && !isWide && unfolded) set({ wide: null });
    else if (isWide && wideOf !== open) set({ wide: open });
  }, [wideOf, isWide, unfolded, open, set]);
  // A card opens its request first and asks for the room then (ui/cards/use.ts).
  useCommand("wide", {
    run: () => set({ wide: isWide ? null : useView.getState().request }),
  });
  // Esc goes one step back at a time: a view of the card, the card of a step, the wide card.
  const isInCard = useOffered("card.back") !== undefined;
  const step = useCanvas((chosen) => chosen.step);
  useCommand(
    "canvas.smaller",
    isWide && !isInCard && step === null
      ? { keys: "Escape", run: () => set({ wide: null }) }
      : null,
  );

  // The one button gives way to the other, and the focus goes with it.
  const pressed = useRef(false);
  const fold = (panel: boolean) => () => {
    pressed.current = true;
    set({ panel });
  };
  const follow = (element: HTMLButtonElement | null) => {
    if (!element || !pressed.current) return;
    pressed.current = false;
    focusWhenMade(element);
  };

  // Those of a computer that is away keep their place and are in no number.
  const elsewhere = useConnected(others).length;
  const count = mine.length > 0 ? waiting : elsewhere;
  if (mine.length + others.length === 0 && !away && !ended && !changed) return null;
  const title = titleOf(beside);
  if (!unfolded)
    return (
      <Region label={title} className="cv-handle">
        <button
          ref={follow}
          type="button"
          aria-expanded="false"
          className={names(count === 0 && "cv-quiet")}
          onClick={fold(true)}
        >
          {title}
          {count > 0 && <i>{count}</i>}
        </button>
      </Region>
    );
  const isTurning = isWide && all.some(({ id }) => id !== open);
  const shown = isTurning ? place : count;
  // The others are counted only where the title speaks of them.
  const isCounted = count > 0 && (mine.length > 0 || (!away && !ended && !changed));
  return (
    <Region label={title} className={names("cv-panel", isWide && "cv-panel-wide")}>
      <Head title={title} count={isCounted ? shown : null}>
        {isTurning && <Turns onTurn={(by) => set({ wide: turn(by) })} />}
        {isWide ? (
          <Tool
            label={t("side.smaller")}
            icon="minimize-2"
            size={16}
            onPress={() => set({ wide: null })}
          />
        ) : (
          <Tool
            ref={follow}
            label={t("side.fold")}
            icon="panel-right-close"
            onPress={fold(false)}
          />
        )}
      </Head>
      <Trouble away={away} ended={ended} />
      {mine.length > 0 && <Requests mine={mine} wide={isWide} />}
      {!isWide && changed && <Changed changed={changed} />}
      {!isWide && <Others requests={others} />}
    </Region>
  );
}
