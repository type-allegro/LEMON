// Between the two versions: the question, what went in, and below it what follows the answer and the
// field for own words.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Cut, isEnter, isEscape } from "../../base/index.ts";
import { useBehind } from "../../cards/use.ts";
import { keep } from "../../common/asks/answers.ts";
import { useKept } from "../../common/asks/use.ts";
import { KitButton, StateMark } from "../../kit/index.ts";
import { t, tc } from "../../l10n/index.ts";
import { useCommand } from "../../state/keys.ts";
import { Refused } from "./parts.tsx";
import { chosenText, nameOf, OWN, useMarked, type Asked, type Two } from "./use.ts";

const STATE = {
  differ: "card.differ",
  same: "two.same",
  open: "start.compare.notYet",
} as const;

/** The question with its number, and the examples whose lines join the two cards. */
export function Asks({ two, title, number }: { two: Two; title: string; number: number | null }) {
  return (
    <div className="cv-two-asks">
      <h2>
        {number !== null && (
          <em className="cv-two-pin">
            <span className="ui-unseen">{t("card.number", { number })}</span>
            <span aria-hidden="true">{number}</span>
          </em>
        )}
        <span>{title}</span>
      </h2>
      <ul aria-label={title}>
        {two.rows.map(({ input, state }, i) => (
          <li key={i} data-example={state}>
            <code>
              <Cut>{input}</Cut>
            </code>
            <span>{t(STATE[state])}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** So many of the steps that wait are named. */
const NAMED = 3;

const thenOf = (checks: number | null): string =>
  checks === null
    ? t("ask.then.checks")
    : checks === 0
      ? t("ask.then.only")
      : t("ask.then.count", { count: checks });

function Follows({ asked: { request, detail } }: { asked: Asked }) {
  const behind = useBehind(request);
  const more = behind.length - NAMED;
  return (
    <>
      <b>{t("two.then")}</b>
      <ul>
        {[thenOf(detail.checks), ...behind.slice(0, NAMED)].map((name, i) => (
          <li key={i}>
            <StateMark state="todo" size={15} />
            <span>{name}</span>
          </li>
        ))}
      </ul>
      {more > 0 && <p>{t("two.then.more", { count: more })}</p>}
    </>
  );
}

function Chosen({ two, asked }: { two: Two; asked: Asked }) {
  const { taken, sides } = two;
  const mark = useMarked<HTMLElement>(taken, asked.mine);
  if (!taken) {
    const { ended } = asked.request;
    // It ended without an answer: the whole work was thrown away.
    return asked.isOpen ? (
      <Follows asked={asked} />
    ) : (
      <b>{ended ? tc(ended.text) : t("two.gone")}</b>
    );
  }
  const side = sides.find(({ agent }) => agent === taken.by);
  const what = side ? nameOf(side) : taken.words;
  return (
    <>
      <b ref={mark} tabIndex={-1}>
        {chosenText(taken)}
      </b>
      {what !== "" && (
        <ul>
          <li>
            <StateMark state="done" size={15} />
            <span>{side ? what : t("ask.quote", { words: what })}</span>
          </li>
        </ul>
      )}
    </>
  );
}

/** What follows the answer, or what it was; the other files that wait; and the own words. */
export function Then({
  two,
  asked,
  onNext,
}: {
  two: Two;
  asked: Asked;
  onNext: (request: string) => void;
}) {
  const { count, next } = two.others;
  return (
    <div className="cv-two-then">
      <div className="cv-two-box">
        <Chosen {...{ two, asked }} />
        {count > 0 && (
          <p className="cv-two-files">
            {t("two.files", { count })}
            {next !== null && (
              <button type="button" onClick={() => onNext(next)}>
                {t("start.compare.after")}
              </button>
            )}
          </p>
        )}
      </div>
      {asked.isOpen && !two.taken && <Own two={two} id={asked.request.id} />}
    </div>
  );
}

function Own({ two, id }: { two: Two; id: string }) {
  const words = useKept("words", id);
  // Words that were left half written are there again.
  const [isWriting, setWriting] = useState(words !== "");
  const [moved, setMoved] = useState<"field" | "button" | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (moved !== null) (moved === "field" ? field : button).current?.focus();
  }, [moved]);
  const back = () => {
    setWriting(false);
    setMoved("button");
  };
  useCommand("two.own.back", isWriting ? { keys: "Escape", run: back } : null);
  if (!isWriting)
    return (
      <div className="cv-two-own">
        <KitButton
          ref={button}
          off={!two.isAsking}
          onClick={() => {
            setWriting(true);
            setMoved("field");
          }}
        >
          {t("card.own")}
        </KitButton>
      </div>
    );
  const own = words.trim();
  const press = (event: KeyboardEvent) => {
    if (isEscape(event)) back();
    // Enter in an empty field is no answer: only the button says what goes without words.
    else if (!isEnter(event) || event.shiftKey) return;
    else if (own !== "") two.combine(own);
    event.preventDefault();
    event.stopPropagation();
  };
  return (
    <div className="cv-two-own">
      <p>{t("card.own.text")}</p>
      <textarea
        ref={field}
        aria-label={t("card.own.label")}
        value={words}
        onChange={({ target }) => keep("words", id, target.value)}
        onKeyDown={press}
      />
      {two.refused?.by === OWN && <Refused className="cv-two-refused">{two.refused.why}</Refused>}
      {/* Without words the agent puts both together as it thinks best. */}
      <KitButton kind="dark" {...two.of(OWN)} onClick={() => two.combine(own)}>
        {t(own === "" ? "ask.combine" : "parts.field.send")}
      </KitButton>
      <KitButton onClick={back}>{t("card.back")}</KitButton>
    </div>
  );
}
