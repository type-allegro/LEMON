// The requests of the agents in the canvas of Lite and in the timeline of Pro (docs/canvas-timeline.md
// section 5): a card for each that waits in the project on screen, from the oldest, and a line for what
// was answered a moment ago or is answered elsewhere. This is the only way in. What a card does is the behaviour of
// ui/common/asks/ (docs/desktop.md chapter 7); how it looks is that of docs/design/canvas-timeline.
// The panel or the column around it scrolls.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppRequest } from "../../shared/app.ts";
import { List, names } from "../base/index.ts";
import { fieldOf, forgetGone } from "../common/asks/answers.ts";
import { isAnswerable } from "../common/asks/order.ts";
import { LOOK, type Look } from "../kit/look.ts";
import { t } from "../l10n/index.ts";
import { useLanguage } from "../l10n/react.ts";
import { useData } from "../state/data.ts";
import { useView } from "../state/view.ts";
import { isAway, useConnected, usePlace } from "../where/index.ts";
import { ApplyCard } from "./apply.tsx";
import { AwayCard } from "./away.tsx";
import { ConflictCard } from "./conflict.tsx";
import { aloneOf, numbersOf, stackOf } from "./order.ts";
import { PlanCard } from "./plan.tsx";
import { QuestionCard } from "./question.tsx";
import { Row } from "./row.tsx";
import { ToolCard } from "./tool.tsx";
import { CardPlace, goOn, useStill, type Left, type Place, type Shape, type Tight } from "./use.ts";
import "../kit/tokens.css";
import "./tokens.css";
import "./cards.css";
import "./far.css";

export interface CardsProps {
  /**
   * The requests of the project on screen that are open, and those that ended a moment ago. The lines
   * for those of other projects are the screen's: one that is given all the same is not drawn.
   */
  requests: readonly AppRequest[];
  look: Look;
  /**
   * The panel is wide (424 px): only the open card (`view.request`, else the first), which shows all
   * that is known and says its keys. The head of the panel goes from one to the next.
   */
  wide?: boolean;
  /** Only the open card, in the usual width, with the rows below it: the sheet of a narrow window. */
  one?: boolean;
  /**
   * In the timeline. `bare` for the large timeline: the two oldest side by side, without their last
   * line and without rows; the screen gives each its width by `data-kind`. `low` for the narrow
   * window: allow and choose are the title and the buttons, and the button that shows the rest.
   */
  shape?: Shape;
  /**
   * In the timeline, for a low window. `low`: a command that cannot be undone has its content side by
   * side. `lowest`: allow and choose also have their title and the time on one line, and no reason.
   */
  tight?: Tight | null;
  /**
   * They are of a project that this computer does not have (elsewhere.tsx), and each stands where its
   * line was. They have no numbers and no keys, which are those of the project on screen; this puts
   * them back.
   */
  onFold?: () => void;
  /** With `onFold`: a press opened it, so the focus goes with it. */
  byPerson?: boolean;
}

/** So many have room beside each other above the large timeline. */
const BESIDE = 2;

interface OpenProps {
  request: AppRequest;
  number: number | null;
  byPerson: boolean;
}

const Card = memo(function Card({ request, ...common }: OpenProps) {
  // It keeps its last drawing, so it follows a change of the language itself.
  useLanguage();
  const place = usePlace(request.id);
  const { detail } = request;
  const props = { request, ...common };
  if (place !== null && isAway(place)) return <AwayCard {...props} place={place} />;
  switch (detail.kind) {
    case "tool":
      return <ToolCard {...props} detail={detail} />;
    case "question":
      return <QuestionCard {...props} detail={detail} />;
    case "plan":
      return <PlanCard {...props} detail={detail} />;
    case "apply":
      return <ApplyCard {...props} detail={detail} />;
    case "conflict":
      return <ConflictCard {...props} detail={detail} />;
  }
});

/** The results the person put below the others, as one text: it changes only when they do. */
const useLater = (requests: readonly AppRequest[]): ReadonlySet<string> => {
  const later = useView(({ typed }) =>
    JSON.stringify(requests.flatMap(({ id }) => (typed[fieldOf("later", id)] ? [id] : []))),
  );
  return useMemo(() => new Set(JSON.parse(later) as string[]), [later]);
};

const NO_NUMBERS: ReadonlyMap<string, number> = new Map();

export function Cards({
  requests,
  look,
  wide = false,
  one = false,
  onFold,
  byPerson = false,
  ...timeline
}: CardsProps) {
  useLanguage();
  const { shape = "full", tight = null }: Pick<CardsProps, "shape" | "tight"> =
    look === "timeline" ? timeline : {};
  const chosen = useView((view) => view.request);
  const project = useView((view) => view.project);
  const shown = onFold ? null : project;
  const { cards: waiting, rows } = stackOf(requests, shown, chosen, useLater(requests));
  const isAlone = wide || one;
  const alone = aloneOf(waiting, useConnected(waiting), chosen);
  const cards = isAlone
    ? [alone].filter((card) => card !== null)
    : waiting.slice(0, shape === "bare" ? BESIDE : undefined);
  // One of a computer that is away has no buttons, so the keys are those of the next.
  const keyed = useConnected(cards)[0]?.id;
  const ids = JSON.stringify(cards.map(({ id }) => id));
  // The number is that of the pin on the map (SPEC.md 7.2). The timeline has no pins and no numbers.
  const numbers = look === "canvas" && !onFold ? numbersOf(requests, shown) : NO_NUMBERS;
  const isStill = useStill(
    ids +
      JSON.stringify(
        [...waiting, ...rows].filter(({ state }) => state === "open").map(({ id }) => id),
      ),
  );

  const [pressed, setPressed] = useState<string | null>(null);
  // A row to press is a result that was put off: it waits with the others again.
  const openRow = useCallback((id: string) => {
    const view = useView.getState();
    setPressed(id);
    view.type(fieldOf("later", id), "");
    view.openRequest(id);
  }, []);

  // What was typed goes with its request. The other projects have some too.
  useEffect(() => {
    const { state, requests: all } = useData.getState();
    if (state === "ready") forgetGone(all.map(({ id }) => id));
  }, [requests]);

  // An answered request leaves its place, and the focus goes on from there.
  const root = useRef<HTMLDivElement>(null);
  const left = useRef<Left | null>(null);
  const places = useRef<string[]>([]);
  useEffect(() => {
    places.current = JSON.parse(ids) as string[];
    if (left.current === null || places.current.includes(left.current.id)) return;
    goOn(root.current, left.current);
    left.current = null;
  }, [ids]);
  useEffect(
    () => () => {
      if (left.current !== null) goOn(null, left.current);
    },
    [],
  );

  // The one the person opened elsewhere, such as on the map, comes into view among the others.
  useEffect(() => {
    if (chosen === null) return;
    const card = root.current?.querySelector(`.cd-card[data-request="${CSS.escape(chosen)}"]`);
    card?.scrollIntoView({ block: "nearest" });
  }, [chosen]);

  const folds = useRef(onFold);
  useEffect(() => {
    folds.current = onFold;
  });
  const isFolding = onFold !== undefined;
  const fold = useMemo(() => (isFolding ? () => folds.current?.() : undefined), [isFolding]);
  const [first, others] = useMemo<[Place, Place]>(() => {
    const leave = (id: string | null) => {
      left.current = id === null ? null : { id, place: places.current.indexOf(id) };
    };
    const place = { look, wide, shape, tight, isStill, leave, fold };
    return [
      { ...place, isFirst: !fold },
      { ...place, isFirst: false },
    ];
  }, [look, wide, shape, tight, isStill, fold]);
  const lines =
    shape === "bare" ? [] : wide ? rows.filter((request) => !isAnswerable(request)) : rows;
  return (
    <div
      ref={root}
      className={names(
        "cd",
        LOOK[look],
        wide && "cd-wide",
        one && "cd-one",
        shape === "bare" && "cd-bare",
        tight !== null && "cd-tight",
      )}
    >
      {cards.map((request) => (
        <CardPlace key={request.id} value={request.id === keyed ? first : others}>
          <Card
            request={request}
            number={numbers.get(request.id) ?? null}
            byPerson={byPerson || pressed === request.id}
          />
        </CardPlace>
      ))}
      {lines.length > 0 && (
        <div className="cd-rows">
          <List label={t("ask.others")}>
            {lines.map((request) => (
              <Row
                key={request.id}
                request={request}
                number={numbers.get(request.id) ?? null}
                onOpen={openRow}
              />
            ))}
          </List>
        </div>
      )}
    </div>
  );
}
