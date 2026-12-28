// One or several questions of an agent (docs/desktop.md section 7.4). They stand one after the other
// and are sent together.
import { useState } from "react";
import type { AppRequest, QuestionDetail } from "../../../shared/app.ts";
import {
  Button,
  Buttons,
  Checkbox,
  Facts,
  GrowField,
  IconButton,
  isEnter,
  names,
  RadioList,
  TextField,
} from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useView } from "../../state/view.ts";
import {
  answerOf,
  firstOpen,
  keepChoice,
  keepPlace,
  keepWords,
  placeIn,
  readGiven,
  type Question,
} from "./answers.ts";
import { Frame, type CardProps } from "./frame.tsx";
import { useAnswer, useKept, useStepName, type Answer } from "./use.ts";
import { plainOf, Quote, Told } from "./words.tsx";

const LABEL = { one: "ask.words", other: "ask.words.or" } as const;
const hintOf = ({ options }: Question) => t(options.length > 0 ? LABEL.other : LABEL.one);

/** Sends all answers. When one is missing it shows that question, sends nothing and says false. */
function sendAll(
  request: AppRequest,
  detail: QuestionDetail,
  answer: Answer,
  button: string,
): boolean {
  const missing = firstOpen(request.id, detail);
  if (missing >= 0) keepPlace(request.id, detail, missing);
  const sent = answerOf(request, detail);
  if (!sent) return false;
  answer.press(button, () =>
    sent.method === "approval.decide"
      ? answer.send(sent.method, sent.params)
      : answer.send(sent.method, sent.params),
  );
  return true;
}

interface PartProps {
  request: AppRequest;
  detail: QuestionDetail;
  question: Question;
  answer: Answer;
}

/** One question with one answer: a press on a choice is the answer. */
function Choose({ request, detail, question, answer }: PartProps) {
  if (question.options.length === 0) return null;
  return (
    <ul className="asks-choose">
      {question.options.map(({ label, about }, place) => (
        <li key={place}>
          <strong>
            <Told>{label}</Told>
          </strong>
          {about && (
            <p>
              <Told>{about}</Told>
            </p>
          )}
          <Button
            kind="answer"
            aria-label={t("ask.choose.one", { label: plainOf(label) })}
            {...answer.of(String(place))}
            onClick={() => {
              keepChoice(request.id, question, place);
              sendAll(request, detail, answer, String(place));
            }}
          >
            {t("ask.choose")}
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** The choices of a question that is not sent yet. */
function Options({ request, question }: PartProps) {
  const chosen = useKept("chosen", request.id, question);
  if (question.options.length === 0) return null;
  const { chosen: places } = readGiven(question, chosen, "");
  const choose = (place: number) => keepChoice(request.id, question, place);
  const text = ({ label, about }: Question["options"][number]) => (
    <>
      <b>
        <Told>{label}</Told>
      </b>
      {about && (
        <small>
          <Told>{about}</Told>
        </small>
      )}
    </>
  );
  return (
    <div className="asks-options">
      {question.several ? (
        <div className="ui-choices" role="group" aria-label={plainOf(question.text)}>
          {question.options.map((option, place) => (
            <Checkbox key={place} on={places.includes(place)} onChange={() => choose(place)}>
              {text(option)}
            </Checkbox>
          ))}
        </div>
      ) : (
        <RadioList
          label={plainOf(question.text)}
          value={places.length > 0 ? String(places[0]) : null}
          choices={question.options.map((option, place) => ({
            id: String(place),
            text: text(option),
          }))}
          onChoose={(place) => choose(Number(place))}
        />
      )}
    </div>
  );
}

/** The field for an answer in the person's own words. */
function Own({ request, detail, question, answer, onEnter }: PartProps & { onEnter?: () => void }) {
  const chosen = useKept("chosen", request.id, question);
  const words = useKept("words", request.id, question);
  const { busy, off } = answer.of("words");
  // A choice took the place of the words. They stay to be read, and count again with the next letter.
  const isIdle = !question.several && chosen !== "" && words !== "";
  const type = (next: string) => keepWords(request.id, question, next);
  const send = () => {
    if (off) return;
    // The words on screen are what Enter sends, also when a choice was tried before.
    keepWords(request.id, question, words);
    sendAll(request, detail, answer, "words");
  };
  if (question.secret)
    return (
      <TextField
        className={names("asks-secret", isIdle && "asks-secret-idle")}
        type="password"
        label={hintOf(question)}
        value={words}
        onType={type}
        onSend={onEnter ?? send}
        end={
          !onEnter && (
            <IconButton
              icon="send"
              size={14}
              label={t("parts.field.send")}
              busy={busy}
              onClick={send}
            />
          )
        }
      />
    );
  return (
    <GrowField
      className={names("asks-own", isIdle && "asks-own-idle")}
      label={hintOf(question)}
      value={words}
      onType={type}
      busy={busy}
      {...(onEnter
        ? {
            onKeyDown: (event) => {
              if (!isEnter(event) || event.shiftKey) return;
              event.preventDefault();
              onEnter();
            },
          }
        : { onSend: send })}
    />
  );
}

export function QuestionCard({ request, detail, size, byPerson }: CardProps<QuestionDetail>) {
  const answer = useAnswer(request.id);
  const step = useStepName(request);
  const count = detail.questions.length;
  /** Set by a press of Send. The sentence goes with the answer to the question it is about. */
  const [missed, setMissed] = useState<number | null>(null);
  const isMissing = useView(() => missed !== null && firstOpen(request.id, detail) === missed);
  const part = placeIn(detail, useKept("place", request.id));
  const question = detail.questions[part];
  if (!question) return null;

  const props: PartProps = { request, detail, question, answer };
  const isDirect = count === 1 && !question.several;
  const isLast = part === count - 1;
  const go = (to: number) => keepPlace(request.id, detail, to);
  const next = () => {
    if (answer.off) return;
    if (!isLast) return go(part + 1);
    const isSent = sendAll(request, detail, answer, "send");
    setMissed(isSent ? null : firstOpen(request.id, detail));
  };
  return (
    <Frame
      request={request}
      size={size}
      byPerson={byPerson}
      title={<Told>{question.text}</Told>}
      about={step}
      refused={isMissing ? t("ask.refused.unanswered") : answer.refused}
      foot={
        isDirect ? (
          <Own {...props} />
        ) : (
          <>
            <Own key={part} {...props} onEnter={next} />
            <Buttons label={t("ask.answer")}>
              {count > 1 && (
                <p className="asks-place">{t("ask.place", { place: part + 1, count })}</p>
              )}
              {part > 0 && (
                <Button size="card" off={answer.off} why={answer.why} onClick={() => go(part - 1)}>
                  {t("ask.back")}
                </Button>
              )}
              <Button kind="answer" size="card" {...answer.of("send")} onClick={next}>
                {isLast ? t("ask.send", { count }) : t("ask.next")}
              </Button>
            </Buttons>
          </>
        )
      }
    >
      {detail.why &&
        (size === "lite" ? (
          <p className="asks-why">
            <Quote>{detail.why}</Quote>
          </p>
        ) : (
          <Facts rows={[{ name: t("ask.row.reason"), value: <Quote>{detail.why}</Quote> }]} />
        ))}
      {isDirect ? <Choose {...props} /> : <Options key={part} {...props} />}
    </Frame>
  );
}
