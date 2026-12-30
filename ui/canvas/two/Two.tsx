// Two answers side by side on the canvas (docs/canvas-timeline.md section 14, SPEC.md 7.7): a card for
// each version, between them the question with its examples and the lines that join both. It stands in
// the place of the board until the person leaves it.
import { useMemo, useState } from "react";
import { names } from "../../base/index.ts";
import { numbersOf } from "../../cards/order.ts";
import { useTitle } from "../../cards/parts.tsx";
import { CardPlace, useStill, type Place } from "../../cards/use.ts";
import { KitIcon } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useData } from "../../state/data.ts";
import { useCommand } from "../../state/keys.ts";
import { useHostReady } from "../../state/shell.ts";
import { isAway, Where } from "../../where/index.ts";
import { useCanvas } from "../state.ts";
import { Asks, Then } from "./Middle.tsx";
import { Held } from "./parts.tsx";
import { useAsked, useCompared, useTwo, useWhole, type Asked, type Compared } from "./use.ts";
import { Version, useEnds } from "./Version.tsx";
import "./two.css";

const leave = () => useCanvas.getState().set({ page: null });

interface ViewProps {
  asked: Asked;
  compared: Compared;
  /** The version whose code has the room, by its letter. */
  full: string | null;
  onFull: (agent: string | null) => void;
}

function View({ asked, compared, full, onFull }: ViewProps) {
  const { request } = asked;
  const two = useTwo(asked, compared);
  const title = useTitle(request);
  const number = useData(({ requests }) => numbersOf(requests, request.project).get(request.id));
  const whole = useWhole(asked, compared, compared.of !== null);
  const ends = useEnds(asked, compared, two.sides);
  return (
    <div className="cv-two-grid" data-asking={two.isAsking || undefined}>
      <Asks two={two} title={title} number={two.isAsking ? (number ?? null) : null} />
      {two.sides.map((side, n) => (
        <Version
          key={side.agent}
          {...{ two, side, compared }}
          ended={ends[n] ?? null}
          whole={whole.lines(side.agent)}
          isFull={full === side.agent}
          onFull={() => onFull(full === side.agent ? null : side.agent)}
        />
      ))}
      <Then
        {...{ two, asked }}
        onNext={(page) => useCanvas.getState().set({ page: { kind: "two", request: page } })}
      />
    </div>
  );
}

function Shown({ asked, full, onFull }: Omit<ViewProps, "compared">) {
  const compared = useCompared(asked);
  // The rows move the buttons when they come.
  const isStill = useStill(`${asked.request.id} ${compared.of?.examples.length}`);
  const place = useMemo<Place>(
    // The view is the one place of its request: all of it, and the keys are for it.
    () => ({
      look: "canvas",
      wide: false,
      shape: "full",
      tight: null,
      isFirst: true,
      isStill,
      leave: () => {},
    }),
    [isStill],
  );
  return (
    <CardPlace value={place}>
      <View {...{ asked, compared, full, onFull }} />
    </CardPlace>
  );
}

export function Two() {
  useLanguage();
  const id = useCanvas(({ page }) => page?.request ?? null);
  const asked = useAsked(id);
  const place = asked?.place ?? null;
  const isReady = useHostReady() && !isAway(place);
  /** Of the request it was pressed for: the next file begins with its short lines. */
  const [pressed, setPressed] = useState<{ id: string | null; agent: string | null }>();
  const full = pressed?.id === id ? pressed.agent : null;
  useCommand("two.leave", { keys: "Escape", run: leave });
  return (
    <section
      className={names("cv-two", !isReady && "cv-two-away", full !== null && "cv-two-full")}
      data-region=""
      tabIndex={-1}
      aria-label={t("two.view")}
    >
      <div className="cv-two-top">
        <button type="button" className="cv-two-back" onClick={leave}>
          <KitIcon name="chevron-left" size={16} />
          {t("two.map")}
        </button>
        <Where place={place} />
      </div>
      <Held className="cv-two-held" place={place} />
      {asked ? (
        <Shown
          key={asked.request.id}
          {...{ asked, full }}
          onFull={(agent) => setPressed({ id, agent })}
        />
      ) : (
        <p className="cv-two-gone">{t("two.gone")}</p>
      )}
    </section>
  );
}
