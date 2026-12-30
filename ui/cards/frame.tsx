// What every card has (docs/design/canvas-timeline/SPEC.md chapter 9): who asks and since when, the
// title, the answers, and the line below them. The answers stay in view when the card is higher than
// the panel that scrolls it.
import { useEffect, useId, useRef, type ReactNode, type SyntheticEvent } from "react";
import type { AppRequest } from "../../shared/app.ts";
import { AgentMark, AgentMarks, Buttons, Cut, Icon, names } from "../base/index.ts";
import { agentOf } from "../common/asks/use.ts";
import { t } from "../l10n/index.ts";
import { useData } from "../state/data.ts";
import { isAway, usePlace as useWhere, Where } from "../where/index.ts";
import { Fold, Larger, Pin, Since } from "./parts.tsx";
import { largerOf, useAsked, useBehind, usePlace, useTall, useWay } from "./use.ts";

export interface CardProps<D = AppRequest["detail"]> {
  request: AppRequest;
  detail: D;
  /** Its place among those that wait in this project. */
  number: number | null;
  /** The person opened it with a press, so the focus goes with it. */
  byPerson: boolean;
}

/** The feature the step of a request belongs to, for a card with room. */
const useFeature = ({ project, step }: AppRequest, wide: boolean): string | null =>
  useData(({ plans }) => {
    const plan = wide ? plans[project] : null;
    const feature = plan?.steps.find(({ id }) => id === step)?.feature;
    return plan?.features.find(({ id }) => id === feature)?.name ?? null;
  });

/** The way to the view with more of a request, which a card of the timeline has at its upper right. */
function useLarger(request: AppRequest, isMain: boolean): (() => void) | null {
  const { look } = usePlace();
  const command = largerOf(request)?.command ?? null;
  return useWay(look === "timeline" && isMain ? command : null, request);
}

interface HeadProps extends Pick<CardProps, "request" | "number"> {
  /** The card shows the request, and not a field for words about it. */
  isMain: boolean;
  /** Who asks is only heard: there is no room for the name. */
  isShort: boolean;
  /** The title, where it stands on the same line. */
  title?: ReactNode;
}

function Head({ request, number, isMain, isShort, title }: HeadProps) {
  const { look, wide, fold } = usePlace();
  const { agent, agents, detail } = request;
  const where = useWhere(request.id);
  const feature = useFeature(request, wide);
  const larger = largerOf(request);
  const toLarger = useLarger(request, isMain);
  // Two answers of two agents: the marks say whose.
  const isDiffering = detail.kind === "conflict" && detail.sides.length === 2;
  const who = isDiffering ? t("card.differ") : agentOf(request);
  return (
    <div className="cd-who">
      {number !== null && <Pin number={number} />}
      {agents ? (
        <AgentMarks agents={agents} named={!isDiffering} />
      ) : (
        <AgentMark agent={agent} named />
      )}
      {look === "canvas" ? (
        where === null ? (
          <span>
            {feature === null ? who : `${who}, ${feature}`}, <Since at={request.at} look={look} />
          </span>
        ) : (
          <>
            <span>{who}</span>
            <Where place={where} />
            <span className="cd-who-more">
              {feature !== null && `${feature}, `}
              <Since at={request.at} look={look} />
            </span>
          </>
        )
      ) : (
        <>
          <span className={isShort ? "ui-unseen" : undefined}>{who}</span>
          <Where place={where} />
          {title}
          <Since at={request.at} look={look} />
        </>
      )}
      {toLarger && larger && <Larger label={t(larger.label)} onPress={toLarger} />}
      {fold && !isAway(where) && <Fold onPress={fold} />}
    </div>
  );
}

export interface FrameProps extends Omit<CardProps, "detail"> {
  title: ReactNode;
  isMain?: boolean;
  isDanger?: boolean;
  children?: ReactNode;
  /** The question on the card, by its place. What is asked may be of any length and scrolls by itself. */
  shown?: number;
  /** Why the host did not take the last answer, in its own words. */
  refused: string | null;
  /** The buttons; null where nothing can be answered. */
  answers: ReactNode;
  /** The buttons stand below each other where there is little room. */
  isDown?: boolean;
  /** They say their keys, on the card these are for. */
  hasKeys?: boolean;
  /** Less than the whole request is on it (`useBrief`). */
  brief?: "low" | "line" | null;
  /** At the left of the last line, instead of the steps that wait. */
  note?: ReactNode;
  /** The links at the right of the last line. */
  links?: ReactNode;
}

/** What is typed in or reached with the keys comes to stand above the buttons, which are always seen. */
const showWhole = ({ target, currentTarget }: SyntheticEvent) => {
  if (!(target instanceof Element) || target === currentTarget) return;
  // Not with a press: what is under the pointer must not move away from it.
  if (target.matches(":focus-visible") && !target.closest(".cd-end"))
    target.scrollIntoView({ block: "nearest" });
};

export function Frame({
  request,
  number,
  byPerson,
  title,
  isMain = true,
  isDanger = false,
  children,
  shown,
  refused,
  answers,
  isDown = false,
  hasKeys = false,
  brief = null,
  note,
  links,
}: FrameProps) {
  const name = useId();
  const { look, wide, shape, isFirst } = usePlace();
  const card = useRef<HTMLElement>(null);
  const asked = useAsked(card, shown);
  useTall(card);
  const isGone = isAway(useWhere(request.id));
  const isPressed = useRef(byPerson);
  useEffect(() => {
    if (isPressed.current) card.current?.focus();
    isPressed.current = false;
  }, []);
  // In the canvas a press on the title gives the card more room, and takes it back.
  const toWide = useWay(look === "canvas" && isMain ? "wide" : null, request);
  const behind = useBehind(request).length;
  // The timeline says it on the page of the request (SPEC.md chapter 9).
  const waiting = look === "canvas" && behind > 0 && t("card.waiting", { count: behind });
  // Above the large timeline a card has no last line. That of a question is a way to answer it.
  const hasFoot = brief !== "low" && (shape !== "bare" || request.detail.kind === "question");
  const left = hasFoot && isMain && (note ?? waiting);
  // A card with the way to its view has no links below: they are in that view (SPEC.md chapter 9).
  // What cannot be undone keeps them: the reason of a denial is written from there.
  const hasView = useLarger(request, isMain) !== null && !isDanger;
  const right = hasFoot && !hasView && links;
  const heading = (
    <h3 id={name}>
      {toWide ? (
        <button type="button" aria-expanded={wide} onClick={toWide}>
          {title}
        </button>
      ) : brief === "line" && request.detail.kind === "tool" ? (
        // The command below it is whole.
        <Cut>{title}</Cut>
      ) : (
        title
      )}
    </h3>
  );
  return (
    <article
      ref={card}
      className={names("cd-card", isDanger && "cd-danger", brief && `cd-${brief}`)}
      data-request={request.id}
      data-away={isGone ? "" : undefined}
      data-kind={request.detail.kind}
      data-keys={(hasKeys && isFirst) || undefined}
      tabIndex={-1}
      aria-labelledby={name}
      onInput={showWhole}
      onFocus={showWhole}
    >
      <Head
        request={request}
        number={number}
        isMain={isMain}
        isShort={brief !== null}
        title={brief && heading}
      />
      {!brief && shown === undefined && heading}
      <div className="cd-body">
        {shown === undefined ? (
          brief !== "low" && children
        ) : (
          <div ref={asked} className="cd-asked">
            {heading}
            {children}
          </div>
        )}
        {(answers || refused || left || right) && (
          <div className="cd-end">
            {refused && (
              <p className="cd-refused" role="alert">
                <Icon name="warn" size={14} />
                <span>{refused}</span>
              </p>
            )}
            {answers && (
              <div className={names("cd-answers", isDown && "cd-answers-down")}>
                <Buttons label={t("ask.answer")}>{answers}</Buttons>
              </div>
            )}
            {(left || right) && (
              <div className="cd-foot">
                {left && <span>{left}</span>}
                {right && <span className="cd-links">{right}</span>}
              </div>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
