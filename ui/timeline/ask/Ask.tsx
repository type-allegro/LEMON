// What an answer changes (docs/canvas-timeline.md section 9, SPEC.md 8.4): the whole request above, and
// below it on one line of time what is expected when it is allowed and when it is denied, each with its
// answer. Once the request is over the workbench is there again.
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { names } from "../../base/names.ts";
import { useSize } from "../../canvas/apply/size.ts";
import { Held } from "../../canvas/two/parts.tsx";
import { CardPlace, useStill, type Place } from "../../cards/use.ts";
import { AgentMark, agentName, Source } from "../../kit/index.ts";
import { useNarrowWindow } from "../../kit/narrow.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { useHostReady } from "../../state/shell.ts";
import { Foot } from "../Foot.tsx";
import { useTimeline } from "../state.ts";
import { Allowing, Denying, useAnswers } from "./Answers.tsx";
import { Request } from "./Request.tsx";
import { Options, Rows } from "./Rows.tsx";
import { useAnswered, useAsked, type Answered, type Asked } from "./use.ts";
import "../board/board.css";
import "./ask.css";

const query = "(width >= 1180px)";
function watch(changed: () => void): () => void {
  const list = window.matchMedia(query);
  list.addEventListener("change", changed);
  return () => list.removeEventListener("change", changed);
}
/** The window has room for the facts beside the command, and for the answers beside the pieces. */
const useWideWindow = (): boolean =>
  useSyncExternalStore(watch, () => window.matchMedia(query).matches);

const toNow = () => useTimeline.getState().set({ at: null, playing: false });

/**
 * Leaves the view of a request that is over. The focus goes on to the next card of the workbench
 * (docs/desktop.md section 15.4). Without one it goes on as ui/state/focus.ts says.
 */
function leave(id: string | null): void {
  const { page, request, set } = useTimeline.getState();
  if (page !== "ask" || request !== id) return;
  set({ page: null });
  // The workbench is drawn by then. The host's answer comes before the news of it, so the card of the
  // request can still be there.
  setTimeout(() => {
    if (document.activeElement !== document.body) return;
    const cards = [...document.querySelectorAll<HTMLElement>(".tl .cd-card")];
    cards.find((card) => card.dataset.request !== id)?.focus();
  });
}

/** Whose the expected times are, and why nothing can be answered. */
function Bar({ answered, at }: { answered: Answered; at: number | null }) {
  const { by, isHeld } = answered;
  return (
    <Foot>
      {isHeld ? (
        <Held
          className="tl-ask-held"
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
      ) : (
        <span className="tl-ask-by">
          {by && <AgentMark agent={by} size={16} named />}
          <b>{by ? t("time.ask.by", { agent: agentName(by) }) : t("time.ask.plan")}</b>
          <Source kind="estimate" />
        </span>
      )}
    </Foot>
  );
}

function View({ asked, answered, at }: { asked: Asked; answered: Answered; at: number | null }) {
  const isNarrow = useNarrowWindow();
  const isWide = useWideWindow();
  const view = useRef<HTMLDivElement>(null);
  const request = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const size = useSize(view);
  const card = useSize(request);
  const { id } = asked.request;
  const answers = useAnswers(asked, field, !answered.isHeld, () => leave(id));
  const { minutes, waiting } = answered;

  const rows = {
    answered,
    width: size?.width ?? 0,
    allow: <Allowing answers={answers} />,
    // Escape leaves the field first, and then the view.
    deny: (
      <Denying
        answers={answers}
        onLeave={() => view.current?.closest<HTMLElement>("section")?.focus()}
      />
    ),
  };
  return (
    <>
      <div ref={view} className={names("tl-ask-view", isNarrow && "tl-ask-flow")}>
        <Request ref={request} {...{ asked, minutes, waiting }} />
        {size !== null &&
          card !== null &&
          (isNarrow ? (
            <Options {...rows} />
          ) : (
            <Rows {...rows} isWide={isWide} height={size.height - card.height - ABOVE} />
          ))}
      </div>
      <Bar answered={answered} at={at} />
    </>
  );
}
/** The free height above the request (ask.css). */
const ABOVE = 22;

function Shown({ asked, at }: { asked: Asked; at: number | null }) {
  const answered = useAnswered(asked, at);
  // The answers move when another step is the first one to come.
  const first = answered?.lanes[0]?.find(({ look }) => look === "ahead")?.id ?? "";
  const isStill = useStill(`${asked.request.id} ${answered !== null} ${first}`);
  const place = useMemo<Place>(
    // The view is the one place of its request: all of it, and the keys are for it.
    () => ({
      ...{ look: "timeline", wide: false, shape: "full", tight: null, isFirst: true, isStill },
      leave: () => {},
    }),
    [isStill],
  );
  if (!answered) return <Foot />;
  return (
    <CardPlace value={place}>
      <View {...{ asked, answered, at }} />
    </CardPlace>
  );
}

export function Ask() {
  useLanguage();
  const id = useTimeline(({ request }) => request);
  const at = useTimeline((chosen) => chosen.at);
  const asked = useAsked(id);
  const isReady = useHostReady();
  const isOver = asked === null;
  useEffect(() => {
    if (isOver) leave(id);
  }, [isOver, id]);
  return (
    <section
      className={names("tl-ask", !isReady && "tl-ask-away")}
      data-region=""
      tabIndex={-1}
      aria-label={t("card.ask.look")}
    >
      {asked && <Shown key={asked.request.id} {...{ asked, at }} />}
    </section>
  );
}
