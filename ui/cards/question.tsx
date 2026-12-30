// Questions of an agent with choices, words or both (docs/desktop.md section 7.4). The reference draws
// none: the card is made of the parts of the others. One question with one answer is answered with one
// press; several, or a question with several answers, stand on the card one by one.
import { useState } from "react";
import type { AppRequest, QuestionDetail } from "../../shared/app.ts";
import { Button, Checkbox, RadioList } from "../base/index.ts";
import {
  answerOf,
  firstOpen,
  keepChoice,
  keepPlace,
  keepWords,
  placeIn,
  readGiven,
  type Question,
} from "../common/asks/answers.ts";
import { useKept } from "../common/asks/use.ts";
import { plainOf, Quote, Told } from "../common/asks/words.tsx";
import { t } from "../l10n/index.ts";
import { useView } from "../state/view.ts";
import { Frame, type CardProps } from "./frame.tsx";
import { Link, Pick } from "./parts.tsx";
import { useReply, type Reply } from "./use.ts";
import { Send, Words } from "./words.tsx";

const labelOf = ({ options }: Question) => t(options.length > 0 ? "ask.words.or" : "ask.words");

/** Sends all answers. When one is missing it shows that question, sends nothing and says false. */
function sendAll(
  request: AppRequest,
  detail: QuestionDetail,
  reply: Reply,
  button: string,
): boolean {
  const missing = firstOpen(request.id, detail);
  if (missing >= 0) keepPlace(request.id, detail, missing);
  const sent = answerOf(request, detail);
  if (!sent) return false;
  reply.press(button, () =>
    sent.method === "approval.decide"
      ? reply.send(sent.method, sent.params)
      : reply.send(sent.method, sent.params),
  );
  return true;
}

/** The choices of a question that is not sent yet. */
function Options({ request, question }: { request: AppRequest; question: Question }) {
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
  if (!question.several)
    return (
      <div className="cd-choices">
        <RadioList
          label={plainOf(question.text)}
          value={places.length > 0 ? String(places[0]) : null}
          choices={question.options.map((option, place) => ({
            id: String(place),
            text: text(option),
          }))}
          onChoose={(place) => choose(Number(place))}
        />
      </div>
    );
  return (
    <div className="cd-choices">
      <div className="ui-choices" role="group" aria-label={plainOf(question.text)}>
        {question.options.map((option, place) => (
          <Checkbox key={place} on={places.includes(place)} onChange={() => choose(place)}>
            {text(option)}
          </Checkbox>
        ))}
      </div>
    </div>
  );
}

type PartProps = CardProps<QuestionDetail> & { question: Question; reply: Reply };

/** One question with one answer. A press on a choice is the answer; other words have a field. */
function Direct({ request, detail, number, byPerson, question, reply }: PartProps) {
  const words = useKept("words", request.id, question);
  const hasChoices = question.options.length > 0;
  // Words that were left half written are there again with the card.
  const [isOwn, setOwn] = useState(words !== "");
  const [isOpened, setOpened] = useState(false);
  const isField = !hasChoices || isOwn;
  const send = () => {
    if (reply.off || words.trim() === "") return;
    // The words on screen are what is sent, also when a choice was tried before.
    keepWords(request.id, question, words);
    sendAll(request, detail, reply, "words");
  };
  const back = hasChoices ? () => setOwn(false) : undefined;
  const common = { request, number, byPerson, refused: reply.refused };
  const why = detail.why && (
    <p>
      <Quote>{detail.why}</Quote>
    </p>
  );
  if (isField)
    return (
      <Frame
        {...common}
        title={<Told>{question.text}</Told>}
        shown={0}
        answers={
          <Send
            reply={reply}
            name="words"
            isEmpty={words.trim() === ""}
            onSend={send}
            onBack={back}
          >
            {t("ask.send", { count: 1 })}
          </Send>
        }
      >
        {why}
        <Words
          words={words}
          onType={(next) => keepWords(request.id, question, next)}
          label={labelOf(question)}
          secret={question.secret}
          isOpened={isOpened}
          onSend={send}
          onBack={back}
        />
      </Frame>
    );
  return (
    <Frame
      {...common}
      title={<Told>{question.text}</Told>}
      shown={0}
      answers={null}
      links={
        <Link
          onPress={() => {
            setOwn(true);
            setOpened(true);
          }}
        >
          {labelOf(question)}
        </Link>
      }
    >
      {why}
      <div className="cd-picks" role="group" aria-label={t("ask.answer")}>
        {question.options.map(({ label, about }, place) => (
          <Pick
            key={place}
            title={<Told>{label}</Told>}
            about={about && <Told>{about}</Told>}
            {...reply.of(String(place))}
            onPress={() => {
              keepChoice(request.id, question, place);
              sendAll(request, detail, reply, String(place));
            }}
          />
        ))}
      </div>
    </Frame>
  );
}

/** One of several questions, or one with several answers: they go together, with a press of `Send`. */
function Together({ request, detail, number, byPerson, question, part, reply }: TogetherProps) {
  const { id } = request;
  const count = detail.questions.length;
  const words = useKept("words", id, question);
  /** Set by a press of Send. The sentence goes with the answer to the question it is about. */
  const [missed, setMissed] = useState<number | null>(null);
  const isMissing = useView(() => missed !== null && firstOpen(id, detail) === missed);
  const isLast = part === count - 1;
  const go = (to: number) => keepPlace(id, detail, to);
  const next = () => {
    if (reply.off) return;
    if (!isLast) return go(part + 1);
    const isSent = sendAll(request, detail, reply, "send");
    setMissed(isSent ? null : firstOpen(id, detail));
  };
  return (
    <Frame
      request={request}
      number={number}
      byPerson={byPerson}
      title={<Told>{question.text}</Told>}
      shown={part}
      refused={isMissing ? t("ask.refused.unanswered") : reply.refused}
      answers={
        <>
          <Button kind="answer" {...reply.of("send")} onClick={next}>
            {isLast ? t("ask.send", { count }) : t("ask.next")}
          </Button>
          {part > 0 && (
            <Button off={reply.off} why={reply.why} onClick={() => go(part - 1)}>
              {t("ask.back")}
            </Button>
          )}
        </>
      }
      note={count > 1 && t("ask.place", { place: part + 1, count })}
    >
      {detail.why && (
        <p>
          <Quote>{detail.why}</Quote>
        </p>
      )}
      <Options key={part} request={request} question={question} />
      <Words
        key={`${part}:words`}
        words={words}
        onType={(typed) => keepWords(id, question, typed)}
        label={labelOf(question)}
        hint={labelOf(question)}
        lines={question.options.length > 0 ? 1 : 3}
        secret={question.secret}
        isOpened={false}
        onSend={next}
      />
    </Frame>
  );
}
type TogetherProps = PartProps & { part: number };

export function QuestionCard(props: CardProps<QuestionDetail>) {
  const { request, detail } = props;
  const reply = useReply(request.id);
  const part = placeIn(detail, useKept("place", request.id));
  const question = detail.questions[part];
  if (!question) return null;
  const isDirect = detail.questions.length === 1 && !question.several;
  return isDirect ? (
    <Direct {...props} question={question} reply={reply} />
  ) : (
    <Together {...props} question={question} part={part} reply={reply} />
  );
}
