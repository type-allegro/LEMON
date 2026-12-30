// The answer of one agent: what its version gives for the example in question, what it says of it, what
// it gives for every example, and the button that takes it. Only the button is yellow.
import type { RefObject } from "react";
import { names } from "../../base/index.ts";
import { Given, Refused } from "../../canvas/two/parts.tsx";
import type { Side } from "../../canvas/two/say.ts";
import { chosenText, nameOf, whoOf, type Two } from "../../canvas/two/use.ts";
import { Told } from "../../common/asks/words.tsx";
import { useScrolls } from "../../common/asks/use.ts";
import { AgentMarks, KitButton, StateMark } from "../../kit/index.ts";
import { t } from "../../l10n/index.ts";
import { doneText } from "./Rows.tsx";
import type { RowWork } from "./work.ts";

/** An answer with more letters than these is written smaller. */
const LONG = 12;

export interface AnswerProps {
  two: Two;
  side: Side;
  work: RowWork;
  /** The words that say what was chosen. */
  mark: RefObject<HTMLParagraphElement | null>;
  /** There is no row beside it, so it says itself how long the work took. */
  isAlone: boolean;
}

export function Answer({ two, side, work, mark, isAlone }: AnswerProps) {
  const { taken } = two;
  const n = two.sides.indexOf(side);
  const who = whoOf(side);
  const isTaken = taken?.by === side.agent;
  const list = useScrolls<HTMLUListElement>();
  return (
    <article
      className={names("tl-two-card", isTaken && "tl-two-mine")}
      data-taken={isTaken || undefined}
      aria-label={who}
    >
      <div className="tl-two-answer">
        <p className="tl-two-who">
          <AgentMarks agents={side.tools} size={17} named />
          <b>{who}</b>
          {isAlone && <span>{doneText(work)}</span>}
        </p>
        {side.answer !== null && (
          <b
            className={names("ui-cut", side.answer.length > LONG && "tl-two-long")}
            data-tip-cut=""
          >
            {side.answer}
          </b>
        )}
        {side.says && (
          <p className="tl-two-says" data-tip-cut="">
            <Told>{side.says}</Told>
          </p>
        )}
        {taken ? (
          <p ref={isTaken ? mark : undefined} tabIndex={-1} className="tl-two-end">
            {isTaken && <StateMark state="done" size={16} />}
            <span>{isTaken ? chosenText(taken) : t("two.not")}</span>
          </p>
        ) : (
          <div className="tl-two-take">
            <KitButton
              kind={two.isAsking ? "yellow" : "plain"}
              {...two.of(side.agent)}
              onClick={() => two.take(side.agent)}
            >
              <span className="ui-cut" data-tip-cut="">
                {t("two.choose", { answer: nameOf(side) })}
              </span>
            </KitButton>
            {two.refused?.by === side.agent && (
              <Refused className="tl-two-refused">{two.refused.why}</Refused>
            )}
          </div>
        )}
      </div>
      {two.rows.length > 0 && (
        <ul ref={list} aria-label={t("two.gives", { agent: who })}>
          {two.rows.map(({ input, gives, state }, i) => (
            <li key={i} data-example={state}>
              <code className="ui-cut" data-tip-cut="">
                {input}
              </code>
              <span>
                <Given shown={gives[n] ?? null} waits={two.isAsking} />
              </span>
              {state === "differ" && <i className="ui-unseen">, {t("card.differ")}</i>}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}
