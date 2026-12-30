// Two answers side by side in the timeline (docs/canvas-timeline.md section 14, SPEC.md 8.5): the work
// of both agents on one line of time, a card for the answer of each beside its row, and below them
// the code of both and the field for own words. A window without room for it has the cards, the
// words, the code and the field below each other.
import { useMemo, useState } from "react";
import { duration, names, useNow } from "../../base/index.ts";
import { useTitle } from "../../cards/parts.tsx";
import { CardPlace, useStill, type Place } from "../../cards/use.ts";
import { Held } from "../../canvas/two/parts.tsx";
import {
  useAsked,
  useCompared,
  useMarked,
  useTwo,
  type Asked,
  type Compared,
} from "../../canvas/two/use.ts";
import { AgentMarks, minutesPassed } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useData } from "../../state/data.ts";
import { useCommand } from "../../state/keys.ts";
import { useHostReady } from "../../state/shell.ts";
import { isAway, Where } from "../../where/index.ts";
import { Foot } from "../Foot.tsx";
import { useTimeline } from "../state.ts";
import { Answer } from "./Answer.tsx";
import { Codes } from "./Codes.tsx";
import { useRoom } from "./room.ts";
import { Began, Rows } from "./Rows.tsx";
import { useWork } from "./work.ts";
import { Agree, Own } from "./Words.tsx";
import "./two.css";

const leave = () => useTimeline.getState().set({ page: null });
const toNow = () => useTimeline.getState().set({ at: null, playing: false });

const MINUTE = 60_000;

/** Whose work it is about, how long it stands still, and the question. */
function Head({ asked, isAsking, at }: { asked: Asked; isAsking: boolean; at: number | null }) {
  const { request, place } = asked;
  const title = useTitle(request);
  const feature = useData(({ plans }) => {
    const plan = plans[request.project];
    const own = plan?.steps.find(({ id }) => id === request.step)?.feature;
    return plan?.features.find(({ id }) => id === own)?.name ?? null;
  });
  const waited = useNow((now) => Math.floor((now - request.at) / MINUTE));
  const paused =
    isAsking && waited >= 1 && t("two.paused", { time: pausedFor(waited, request.at) });
  return (
    <header className="tl-two-head">
      <div>
        <p>
          <AgentMarks agents={request.agents ?? [request.agent]} size={17} />
          <span>{[feature, paused].filter(Boolean).join(", ")}</span>
          <Where place={place} />
        </p>
        <h2 data-tip-cut="">{title}</h2>
      </div>
      <Held
        className="tl-two-held"
        place={place}
        past={
          at !== null && (
            <>
              <span>{t("two.past")}</span>
              <button type="button" onClick={toNow}>
                {t("timeline.toNow")}
              </button>
            </>
          )
        }
      />
    </header>
  );
}
/** `3분째`, and from an hour on `1시간 5분`. */
const pausedFor = (minutes: number, since: number) =>
  minutes < 60 ? minutesPassed(minutes) : duration(Date.now() - since);

function View({ asked, compared, at }: { asked: Asked; compared: Compared; at: number | null }) {
  const two = useTwo(asked, compared, at);
  const isWide = useRoom();
  const work = useWork(asked, compared, two.sides, at);
  const mark = useMarked<HTMLParagraphElement>(two.taken, asked.mine);
  /** The version whose code has the room, by its letter. */
  const [full, setFull] = useState<string | null>(null);
  const { count, next } = two.others;

  const head = <Head {...{ asked, at }} isAsking={two.isAsking} />;
  const cards = two.sides.map((side, n) => (
    <Answer key={side.agent} {...{ two, side, mark }} work={work.rows[n]!} isAlone={!isWide} />
  ));
  const agree = <Agree {...{ two, compared }} />;
  const codes = <Codes {...{ asked, compared, full }} sides={two.sides} onFull={setFull} />;
  const own = <Own {...{ two, asked, mark, at }} onLeave={leave} />;
  return (
    <>
      <div
        className={names("tl-two-view", isWide ? "tl-two-wide" : "tl-two-flow")}
        data-asking={two.isAsking || undefined}
        data-full={full ?? undefined}
      >
        {head}
        {isWide ? (
          <>
            {full === null && <Rows work={work} />}
            <div className="tl-two-cards">{cards}</div>
            {codes}
            <div className="tl-two-words">
              {agree}
              {own}
            </div>
          </>
        ) : (
          <>
            <div className="tl-two-cards">{cards}</div>
            {agree}
            {codes}
            {own}
          </>
        )}
      </div>
      <Foot
        end={
          count > 0 && (
            <span className="tl-two-files">
              <span>{t("two.files", { count })}</span>
              {next !== null && (
                <button type="button" onClick={() => useTimeline.getState().set({ request: next })}>
                  {t("start.compare.after")}
                </button>
              )}
            </span>
          )
        }
      >
        <Began rows={work.rows} />
      </Foot>
    </>
  );
}

function Shown({ asked, at }: { asked: Asked; at: number | null }) {
  const compared = useCompared(asked);
  // The answers move the buttons when they come.
  const isStill = useStill(`${asked.request.id} ${compared.of?.examples.length}`);
  const place = useMemo<Place>(
    // The view is the one place of its request: all of it, and the keys are for it.
    () => ({
      look: "timeline",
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
      <View {...{ asked, compared, at }} />
    </CardPlace>
  );
}

export function Two() {
  useLanguage();
  const id = useTimeline(({ request }) => request);
  const at = useTimeline((chosen) => chosen.at);
  const asked = useAsked(id);
  const isReady = useHostReady() && !isAway(asked?.place ?? null);
  useCommand("two.leave", { keys: "Escape", run: leave });
  return (
    <section
      className={names("tl-two", !isReady && "tl-two-away")}
      data-region=""
      tabIndex={-1}
      aria-label={t("two.view")}
    >
      {asked ? (
        <Shown key={asked.request.id} {...{ asked, at }} />
      ) : (
        <>
          <p className="tl-two-gone">{t("two.gone")}</p>
          <Foot />
        </>
      )}
    </section>
  );
}
