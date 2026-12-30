// The requests of a narrow window: one at a time in a sheet from below, or the handle that brings it back
// (SPEC.md chapter 12).
import { useRef } from "react";
import type { AppRequest } from "../../../shared/app.ts";
import { Region } from "../../base/index.ts";
import { Cards } from "../../cards/index.tsx";
import { focusWhenMade } from "../../common/asks/focus.ts";
import { t } from "../../l10n/index.ts";
import { Head, Turns } from "../side/Head.tsx";
import { useTurns } from "../side/use.ts";
import { useCanvas } from "../state.ts";

export function Sheet({ mine }: { mine: readonly AppRequest[] }) {
  const isUp = useCanvas((chosen) => chosen.sheet);
  const { set } = useCanvas.getState();
  const { all, turn, place, count } = useTurns(mine);

  const pressed = useRef(false);
  const fold = (sheet: boolean) => () => {
    pressed.current = true;
    set({ sheet });
  };
  const follow = (element: HTMLButtonElement | null) => {
    if (!element || !pressed.current) return;
    pressed.current = false;
    focusWhenMade(element);
  };

  const title = t("side.waiting");
  if (!isUp)
    return (
      <Region label={title} className="cv-handle cv-handle-low">
        <button
          ref={follow}
          type="button"
          aria-expanded="false"
          className={count === 0 ? "cv-quiet" : undefined}
          onClick={fold(true)}
        >
          {title}
          {count > 0 && <i>{count}</i>}
        </button>
      </Region>
    );
  return (
    <Region label={title} className="cv-sheet">
      <button
        ref={follow}
        type="button"
        className="cv-grab"
        aria-expanded="true"
        aria-label={t("narrow.sheet.fold")}
        onClick={fold(false)}
      />
      {all.length > 1 && (
        <Head title={title} count={place}>
          <Turns onTurn={turn} />
        </Head>
      )}
      <Cards requests={mine} look="canvas" one />
    </Region>
  );
}
