// The upper right of the large timeline (SPEC.md 8.3): the two oldest requests of the project that wait.
// With none it is what the right column of the workbench says there: that the host is away, that a
// conversation ended or how the plan changed. At an earlier moment it tells of that moment.
import { memo, useLayoutEffect, useMemo, useState, type CSSProperties } from "react";
import type { AppRequest, Call } from "../../../shared/app.ts";
import { names } from "../../base/names.ts";
import { Cut } from "../../base/Tooltip.tsx";
import { act } from "../../bridge.ts";
import { Cards } from "../../cards/index.tsx";
import { stackOf } from "../../cards/order.ts";
import { fieldOf } from "../../common/asks/answers.ts";
import { AgentMark, agentName, clockTime, KitIcon } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { useLanguage } from "../../l10n/react.ts";
import { currentMoment } from "../../pro/timeline/moment.ts";
import type { PlanChanged } from "../../scene/types.ts";
import { Controls } from "../../say/index.ts";
import { useJoins } from "../../state/joins.ts";
import { useShell } from "../../state/shell.ts";
import { useView } from "../../state/view.ts";
import { isAway, usePlace, Where } from "../../where/index.ts";
import { useWhole, WorkProvider } from "../bench/data.ts";
import { Rewound } from "../bench/Rewound.tsx";
import { ChangeCard, goesOnText } from "../bench/Turn.tsx";
import { widthOf, type Kind } from "./places.ts";

/** So many cards stand beside each other (`bare` of ui/cards). */
const BESIDE = 2;

/** The requests of the project that have a card here: those ui/cards draws. */
export function useCards(mine: readonly AppRequest[]): readonly AppRequest[] {
  const project = useView((view) => view.project);
  const chosen = useView((view) => view.request);
  const later = useView(({ typed }) =>
    JSON.stringify(mine.flatMap(({ id }) => (typed[fieldOf("later", id)] ? [id] : []))),
  );
  return useMemo(
    () =>
      stackOf(mine, project, chosen, new Set(JSON.parse(later) as string[])).cards.slice(0, BESIDE),
    [mine, project, chosen, later],
  );
}

/** What a card has to say decides how much room it gets while it is alone. */
export function kindOf({ detail }: AppRequest): Kind {
  if (detail.kind === "plan") return "plan";
  if (detail.kind === "apply") return "large";
  const isDanger =
    detail.kind === "tool" && detail.risk.some(({ severity }) => severity === "danger");
  return isDanger ? "large" : "plain";
}

export interface Seen {
  /** The height of each card, and what it was before a form was opened in one. */
  heights: readonly number[];
  closed: readonly number[];
  /** One shows what it asks before it is answered: what `Always` covers, or the reason for a denial. */
  isOpen: boolean;
}
const UNSEEN: Seen = { heights: [], closed: [], isOpen: false };
const CARD = ".cd-card, .tl-chg, .tl-wide-then";
const FORM = `.cd-card:not([data-kind="question"]) :is(.cd-rules, .cd-field)`;

/** What the cards look like now: their texts and their forms make them higher. */
export function useSeen(box: HTMLElement | null): Seen {
  const [seen, setSeen] = useState(UNSEEN);
  useLayoutEffect(() => {
    if (!box) return setSeen(UNSEEN);
    const cards = () => [...box.querySelectorAll<HTMLElement>(CARD)];
    const read = () => {
      const heights = cards().map((card) => card.offsetHeight);
      const isOpen = box.querySelector(FORM) !== null;
      setSeen((now) =>
        now.isOpen === isOpen && now.heights.join() === heights.join()
          ? now
          : { heights, closed: isOpen ? now.closed : heights, isOpen },
      );
    };
    const sizes = new ResizeObserver(read);
    const look = () => {
      sizes.disconnect();
      for (const card of cards()) sizes.observe(card);
      read();
    };
    look();
    const parts = new MutationObserver(look);
    parts.observe(box, { childList: true, subtree: true });
    return () => {
      sizes.disconnect();
      parts.disconnect();
    };
  }, [box]);
  return seen;
}

/** The host is away and nothing waits here. */
function Away() {
  // One that failed is not tried again before the person asks for it.
  const tries = useShell((shell) => shell.host.state !== "failed");
  return (
    <section className="tl-wide-away">
      <KitIcon name="unplug" size={18} />
      <div>
        <b>{t("side.away", { at: currentMoment() })}</b>
        <p>
          {t("side.away.text")} {tries && t("side.away.retry")}
        </p>
        <button type="button" className="tl-wide-link" onClick={() => void act({ do: "start" })}>
          {t("side.away.now")}
        </button>
      </div>
    </section>
  );
}

/** A conversation ended with a step open. It waits for no answer, so nothing is yellow. */
function Ended({ call }: { call: Call }) {
  const { agent, title: about, ended } = call;
  const title = t("time.ended", { time: clockTime(ended?.at ?? 0) });
  const place = usePlace(call.id);
  const joins = useJoins(call.project);
  return (
    <section className={names("tl-chg", isAway(place) && "where-off")} aria-label={title}>
      <div className="tl-who">
        <AgentMark agent={agent} size={18} />
        <Cut>{[agentName(agent, true), about].filter(Boolean).join(", ")}</Cut>
        <Where place={place} />
      </div>
      <h3>{title}</h3>
      <p>{goesOnText(call, place, joins)}</p>
      <div className="tl-answers">
        <Controls call={call} look="timeline" />
      </div>
    </section>
  );
}

/** The column of the workbench at an earlier moment has this height where its list has three lines. */
const LOW = 299;

function Then({ at }: { at: number }) {
  return (
    <WorkProvider value={useWhole()}>
      <section className="tl-wide-then" aria-label={t("time.past.name")}>
        <Rewound at={at} height={LOW} />
      </section>
    </WorkProvider>
  );
}

/** What stands in the place of the cards. */
export type Instead =
  | { is: "then"; at: number }
  | { is: "away" }
  | { is: "ended"; call: Call }
  | { is: "changed"; changed: PlanChanged };

export interface AsksProps {
  ref: (box: HTMLElement | null) => void;
  /** Of the cards, all that end or ended a moment ago too: ui/cards takes them out one by one. */
  requests: readonly AppRequest[];
  instead: Instead | null;
  /** Of one card, and how many stand beside each other. */
  width: number;
  count: number;
}
/** The room round the cards: `padding` of wide.css. */
const ROUND = 30;

export const Asks = memo(function Asks({ ref, requests, instead, width, count }: AsksProps) {
  // It keeps its last drawing, so it follows a change of the language itself.
  useLanguage();
  return (
    <aside
      ref={ref}
      className={names("tl-wide-asks", instead !== null && "tl-wide-asks-one")}
      style={
        {
          "--tl-wide-card": `${width}px`,
          width: widthOf(width, count) + ROUND,
        } as CSSProperties
      }
      aria-label={t(instead?.is === "then" ? "time.past.name" : "time.turn")}
      data-region=""
      tabIndex={-1}
    >
      {instead === null && <Cards requests={requests} look="timeline" shape="bare" />}
      {instead?.is === "then" && <Then at={instead.at} />}
      {instead?.is === "away" && <Away />}
      {instead?.is === "ended" && <Ended key={instead.call.id} call={instead.call} />}
      {instead?.is === "changed" && <ChangeCard changed={instead.changed} />}
    </aside>
  );
});
