import type { ButtonHTMLAttributes, MouseEvent, ReactNode, Ref } from "react";
import { shownKeys, spokenKeys } from "../state/keys.ts";
import { Icon, type IconName } from "./Icon.tsx";
import { names } from "./names.ts";
import { tip } from "./Tooltip.tsx";
import "./Button.css";

type Native = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "disabled" | "children">;

/** Takes a press only when the button is not busy. A busy button keeps the focus. */
const press =
  (busy: boolean, onClick: Native["onClick"]) => (event: MouseEvent<HTMLButtonElement>) => {
    if (busy) return event.preventDefault();
    onClick?.(event);
  };

export interface ButtonProps extends Native {
  ref?: Ref<HTMLButtonElement>;
  children: ReactNode;
  /**
   * `answer` is yellow: it gives an agent what it waits for. `main` is the step a page is there for,
   * `plain` everything else, `quiet` has no frame, `danger` takes something away.
   */
  kind?: "answer" | "main" | "plain" | "quiet" | "danger";
  /** `card` in a request, `page` in the first setup. */
  size?: "small" | "normal" | "card" | "page";
  icon?: IconName;
  /** The keys that do the same, such as `Alt A`. */
  keys?: string;
  /** It opens a menu. */
  menu?: boolean;
  off?: boolean;
  /** Why it is off (15.3), for a person who hears it. What is seen says it beside the button. */
  why?: string;
  /** It was pressed and the answer is on its way. */
  busy?: boolean;
}

export function Button({
  children,
  kind = "plain",
  size = "normal",
  icon,
  keys,
  menu = false,
  off = false,
  why,
  busy = false,
  className,
  onClick,
  ...native
}: ButtonProps) {
  return (
    <button
      {...native}
      type="button"
      className={names("ui-button", `ui-button-${kind}`, `ui-button-${size}`, className)}
      disabled={off}
      aria-description={off ? why : undefined}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      aria-keyshortcuts={spokenKeys(keys)}
      onClick={press(busy, onClick)}
    >
      {busy ? <i className="ui-turning" /> : icon && <Icon name={icon} size={13} />}
      {children}
      {menu && <Icon name="down" size={13} className="ui-button-more" />}
      {keys && <kbd aria-hidden="true">{shownKeys(keys)}</kbd>}
    </button>
  );
}

export interface IconButtonProps extends Native {
  ref?: Ref<HTMLButtonElement>;
  icon: IconName;
  /** Its name, also shown at the pointer. */
  label: string;
  /** Its name for a person who hears it, where the short one does not say of what. */
  name?: string;
  size?: number;
  weight?: number;
  keys?: string;
  /** For a button that switches something: whether it is on. */
  on?: boolean;
  off?: boolean;
  why?: string;
  busy?: boolean;
}

export function IconButton({
  icon,
  label,
  name = label,
  size = 14,
  weight,
  keys,
  on,
  off = false,
  why,
  busy = false,
  className,
  onClick,
  ...native
}: IconButtonProps) {
  return (
    <button
      {...native}
      {...tip(label, keys)}
      type="button"
      className={names("ui-icon-button", className)}
      aria-label={name}
      aria-description={off ? why : undefined}
      aria-pressed={on}
      aria-keyshortcuts={spokenKeys(keys)}
      disabled={off}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={press(busy, onClick)}
    >
      {busy ? <i className="ui-turning" /> : <Icon name={icon} size={size} weight={weight} />}
    </button>
  );
}

/** Buttons that belong together, in one line that breaks when it is narrow. */
export const Buttons = ({ children, label }: { children: ReactNode; label?: string }) => (
  <div className="ui-buttons" role="group" aria-label={label}>
    {children}
  </div>
);
