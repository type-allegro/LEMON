// The field that opens with `Deny` and with `Ask for changes`: a few words for the agent
// (docs/desktop.md sections 7.3, 7.5 and 11.7).
import { useEffect, useRef, type KeyboardEvent } from "react";
import { Button, Buttons, GrowField, isEnter, isEscape } from "../../base/index.ts";
import { t } from "../../l10n/index.ts";
import { useCommand } from "../../state/keys.ts";
import { keep } from "./answers.ts";
import { useKept, type Answer } from "./use.ts";

export interface ReasonProps {
  request: string;
  /** A press opened it. It may also be there when the card is made: then the focus stays. */
  isOpened: boolean;
  /** What the button says that sends it. */
  text: string;
  hint: string;
  /** Without words it is not sent. */
  needed?: boolean;
  answer: Answer;
  onSend: (words: string) => void;
  onBack: () => void;
}

export function Reason({
  request,
  isOpened,
  text,
  hint,
  needed = false,
  answer,
  onSend,
  onBack,
}: ReasonProps) {
  const words = useKept("reason", request);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (isOpened) field.current?.focus();
  }, [isOpened]);
  useCommand("deny", { keys: "Alt D", run: () => field.current?.focus() });
  const { busy, off, why } = answer.of("deny");

  const send = () => {
    if (busy || off) return;
    const said = words.trim();
    if (needed && said === "") field.current?.focus();
    else onSend(said);
  };
  const press = (event: KeyboardEvent) => {
    if (isEscape(event)) {
      event.preventDefault();
      event.stopPropagation();
      onBack();
    } else if (isEnter(event) && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };
  return (
    <>
      <GrowField
        ref={field}
        className="asks-reason"
        label={hint}
        value={words}
        onType={(next) => keep("reason", request, next)}
        onKeyDown={press}
        lines={2}
      />
      <Buttons label={t("ask.answer")}>
        <Button kind="main" size="card" busy={busy} off={off} why={why} onClick={send}>
          {text}
        </Button>
        <Button size="card" off={busy} onClick={onBack}>
          {t("ask.back")}
        </Button>
      </Buttons>
    </>
  );
}
