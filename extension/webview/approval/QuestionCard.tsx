// The question card of `ask_decision` above the composer (docs/extension.md section 10.3): the
// question, why it is asked, the options as buttons, a free-text answer, and Dismiss ("Let the agent
// decide").
import { useId, useState } from "react";
import type { Question } from "../../src/shared/session";
import { t } from "../l10n";
import { keep } from "../words";
import { MoreRequests } from "./ApprovalCard";
import { type ApprovalMessage, answerMessage, waited, who } from "./model";
import "./approval.css";

export interface QuestionCardProps {
  question: Question;
  /** The tool of the asking session (`claude-code`, `codex`, `cursor`). */
  tool: string;
  /** `local`, or the paired desktop host the question came from. */
  host: string;
  /** The host clock now, and when the question was asked (Unix milliseconds), when known. */
  now?: number;
  asked?: number;
  onMessage: (message: ApprovalMessage) => void;
  /** Desktop does not answer: the answer stays, nothing is sent (section 15.4). */
  disabled?: boolean;
  /** Requests of the session that wait besides this one, and how to look at the next. */
  more?: number;
  onNext?: () => void;
}

export function QuestionCard({
  question,
  tool,
  host,
  now,
  asked,
  onMessage,
  disabled = false,
  more = 0,
  onNext,
}: QuestionCardProps) {
  const id = useId();
  const [text, setText] = useState("");
  const answer = text.trim();
  // While desktop does not answer nothing leaves the card; the typed answer stays (15.4).
  const send = (message: ApprovalMessage) => {
    if (!disabled) onMessage(message);
  };
  return (
    <section
      className="ap-card ap-question"
      aria-labelledby={`${id}-q`}
      data-question={question.id}
    >
      {/* One heading row, as the approval card's (N3-P1-2): the icon, who asks, the question,
          and how long it waits at the right end. The question is a flex item of the row, so its
          12em basis is a width; inside a column it was a height and left a gap under it. */}
      <header className="ap-head">
        <span className="codicon codicon-question ap-icon" aria-hidden="true" />
        <span className="ap-who">{t("approval.question.asks", { who: who(tool, host) })}</span>
        <h3 id={`${id}-q`} className="ap-asks">
          {keep(question.question)}
        </h3>
        {now !== undefined && asked !== undefined ? (
          <p className="ap-waiting">{t("approval.waiting", { time: waited(now - asked) })}</p>
        ) : null}
      </header>
      <MoreRequests more={more} onNext={onNext} />
      {question.why ? (
        <div className="ap-row">
          <span className="ap-label">{t("approval.question.why")}</span>
          <p className="ap-reason">
            {keep(question.why)}
            <span className="ap-badge ap-claim">{t("approval.claim")}</span>
          </p>
        </div>
      ) : null}
      {question.options.length > 0 ? (
        <div className="ap-options">
          {question.options.map((option, index) => (
            <button
              key={`${index}-${option.value}`}
              type="button"
              className={option.value === question.default ? "ap-primary" : "ap-secondary"}
              disabled={disabled}
              onClick={() => send(answerMessage(question, host, { option: index }))}
            >
              {option.value === question.default
                ? t("approval.question.default", { label: option.label })
                : option.label}
            </button>
          ))}
        </div>
      ) : null}
      <form
        className="ap-answer"
        onSubmit={(e) => {
          e.preventDefault();
          if (answer) send(answerMessage(question, host, { text: answer }));
        }}
      >
        <label className="ap-field" htmlFor={`${id}-a`}>
          <span>{t("approval.question.answer")}</span>
          <textarea
            id={`${id}-a`}
            rows={2}
            value={text}
            placeholder={t("approval.question.placeholder")}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <div className="ap-actions">
          <button type="submit" className="ap-primary" disabled={!answer || disabled}>
            {t("approval.question.send")}
          </button>
          <button
            type="button"
            className="ap-secondary"
            disabled={disabled}
            onClick={() => send(answerMessage(question, host, { dismiss: true }))}
          >
            {t("approval.question.dismiss")}
          </button>
        </div>
      </form>
      {question.key ? (
        <p className="ap-note">{t("approval.question.key", { key: question.key })}</p>
      ) : null}
    </section>
  );
}
