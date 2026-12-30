// A field in the place of the card: why something is denied, what should change in a plan, or an
// answer in the person's own words. Enter sends, Shift Enter begins a new line, Escape goes back.
import { useEffect, useRef, type CSSProperties, type KeyboardEvent } from "react";
import { Button, GrowField, isEnter, isEscape, TextField } from "../base/index.ts";
import { t } from "../l10n/index.ts";
import { useCommand } from "../state/keys.ts";
import { useAnswerKey, type Reply } from "./use.ts";

export interface WordsProps {
  words: string;
  onType: (words: string) => void;
  /** What the field is for, by its name. */
  label: string;
  hint?: string;
  lines?: number;
  /** The letters are not shown. */
  secret?: boolean;
  /** A press opened it. It may also be there when the card is made: then the focus stays. */
  isOpened: boolean;
  onSend: () => void;
  onBack?: () => void;
}

/** The field alone. Its buttons are `Send`, among the answers of the card. */
export function Words({
  words,
  onType,
  label,
  hint = "",
  lines = 3,
  secret = false,
  isOpened,
  onSend,
  onBack,
}: WordsProps) {
  const field = useRef<HTMLDivElement>(null);
  const focus = () => field.current?.querySelector<HTMLElement>("textarea, input")?.focus();
  useEffect(() => {
    if (isOpened) focus();
  }, [isOpened]);
  useAnswerKey("deny", onBack ? { keys: "Alt D", run: focus } : null);
  // With the focus on a button of the card. The field hears the key itself.
  useCommand("card.back", onBack ? { keys: "Escape", run: onBack } : null);
  const press = (event: KeyboardEvent) => {
    if (onBack && isEscape(event)) {
      event.preventDefault();
      event.stopPropagation();
      onBack();
    } else if (isEnter(event) && !event.shiftKey) {
      event.preventDefault();
      onSend();
    }
  };
  const common = { label, hint, value: words, onType, onKeyDown: press };
  return (
    <div ref={field} className="cd-field" style={{ "--lines": lines } as CSSProperties}>
      {secret ? <TextField {...common} type="password" /> : <GrowField {...common} lines={lines} />}
    </div>
  );
}

export interface SendProps {
  reply: Reply;
  /** The name of the answer, for the button that turns. */
  name: string;
  children: string;
  /** Nothing was written yet, and without words it is not sent. */
  isEmpty?: boolean;
  onSend: () => void;
  onBack?: () => void;
}

/** Where there is no way back the field is the card itself, and its answer is the yellow one. */
export function Send({ reply, name, children, isEmpty = false, onSend, onBack }: SendProps) {
  const { off, ...now } = reply.of(name);
  return (
    <>
      <Button
        kind={onBack ? "main" : "answer"}
        {...now}
        off={off || (isEmpty && !now.busy)}
        onClick={onSend}
      >
        {children}
      </Button>
      {onBack && (
        <Button off={now.busy} onClick={onBack}>
          {t("card.back")}
        </Button>
      )}
    </>
  );
}
