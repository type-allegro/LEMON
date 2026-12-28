import {
  useImperativeHandle,
  useRef,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
} from "react";
import { t } from "../l10n/index.ts";
import { IconButton } from "./Button.tsx";
import { Icon, type IconName } from "./Icon.tsx";
import { names } from "./names.ts";
import "./Field.css";

/** A key that belongs to an input method (Korean, Japanese). Not every one says so in `isComposing`. */
export const isComposed = (event: Pick<globalThis.KeyboardEvent, "isComposing" | "keyCode">) =>
  event.isComposing || event.keyCode === 229;
/** Enter that ends a word of it is not a press of Enter, and Escape that gives one up is not Escape. */
export const isEnter = (event: KeyboardEvent) =>
  event.key === "Enter" && !isComposed(event.nativeEvent);
export const isEscape = (event: KeyboardEvent) =>
  event.key === "Escape" && !isComposed(event.nativeEvent);

interface Common {
  /** Its name for a screen reader. It is also shown while the field is empty, unless `hint` is given. */
  label: string;
  hint?: string;
  value: string;
  onType: (text: string) => void;
  /** Enter. */
  onSend?: () => void;
}

export interface TextFieldProps
  extends Common, Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "children"> {
  ref?: Ref<HTMLInputElement>;
  icon?: IconName;
  /** Why the text cannot be taken. */
  problem?: string;
  end?: ReactNode;
}

export function TextField({
  label,
  hint = label,
  value,
  onType,
  onSend,
  icon,
  problem,
  end,
  className,
  onKeyDown,
  ...native
}: TextFieldProps) {
  return (
    <div className={names("ui-field-box", className)}>
      <div className={names("ui-field", problem && "ui-field-wrong")}>
        {icon && <Icon name={icon} size={13} />}
        <input
          type="text"
          spellCheck={false}
          autoComplete="off"
          {...native}
          aria-label={label}
          aria-invalid={problem ? true : undefined}
          placeholder={hint}
          value={value}
          onChange={(event) => onType(event.target.value)}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            if (onSend && isEnter(event)) onSend();
          }}
        />
        {end}
      </div>
      {problem && (
        <p className="ui-field-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

export interface GrowFieldProps
  extends Common, Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "children"> {
  ref?: Ref<HTMLTextAreaElement>;
  /** The number of lines an empty field has. */
  lines?: number;
  /** The answer is on its way. */
  busy?: boolean;
}

/** Grows with its text. With `onSend`, Enter sends and Shift Enter begins a new line. */
export function GrowField({
  ref,
  label,
  hint = label,
  value,
  onType,
  onSend,
  lines = 1,
  busy = false,
  disabled,
  className,
  onKeyDown,
  ...native
}: GrowFieldProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => field.current as HTMLTextAreaElement);
  const send = () => {
    if (busy || disabled) return;
    if (value.trim() === "") field.current?.focus();
    else onSend?.();
  };
  return (
    <div className={names("ui-field", "ui-field-grow", className)}>
      <textarea
        {...native}
        ref={field}
        rows={lines}
        disabled={disabled}
        aria-label={label}
        placeholder={hint}
        value={value}
        onChange={(event) => onType(event.target.value)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (!onSend || event.shiftKey || !isEnter(event)) return;
          event.preventDefault();
          send();
        }}
      />
      {onSend && (
        <IconButton
          icon="send"
          size={14}
          label={t("parts.field.send")}
          off={disabled}
          busy={busy}
          onClick={send}
        />
      )}
    </div>
  );
}
