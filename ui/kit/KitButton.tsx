// The button of the reference (`Btn`) in both looks. It shows the keys that do the same; the screen
// offers them (ui/state/keys.ts), as the requests of the app do.
import type { ButtonHTMLAttributes, Ref } from "react";
import { names } from "../base/names.ts";
import { shownKeys, spokenKeys } from "../state/keys.ts";
import "./kit.css";

/**
 * `main` is the main answer: yellow in Lite and dark in Pro. `yellow` and `dark` are so in both
 * looks, and `plain` has a frame and no ground.
 */
export type KitButtonKind = "plain" | "main" | "yellow" | "dark";

export interface KitButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "type" | "disabled"
> {
  ref?: Ref<HTMLButtonElement>;
  kind?: KitButtonKind;
  small?: boolean;
  /** The keys that do the same, such as `Alt A`. */
  keys?: string;
  /** It cannot be pressed. */
  off?: boolean;
}

export function KitButton({
  kind = "plain",
  small = false,
  keys,
  off = false,
  className,
  children,
  ...native
}: KitButtonProps) {
  return (
    <button
      {...native}
      type="button"
      className={names(
        "kit-btn",
        kind !== "plain" && `kit-btn-${kind}`,
        small && "kit-btn-small",
        className,
      )}
      disabled={off}
      aria-keyshortcuts={spokenKeys(keys)}
    >
      {children}
      {keys && <kbd aria-hidden="true">{shownKeys(keys)}</kbd>}
    </button>
  );
}
