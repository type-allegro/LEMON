import * as Radix from "@radix-ui/react-dialog";
import { useLayoutEffect, useRef, type KeyboardEvent as Pressed, type ReactNode } from "react";
import { t } from "../l10n/index.ts";
import { goBack, isByKeys } from "../state/focus.ts";
import { IconButton } from "./Button.tsx";
import { Icon, type IconName } from "./Icon.tsx";
import { names } from "./names.ts";
import "./Dialog.css";

const CONTROLS = ":is(a[href], button, input, select, textarea, [tabindex]):not(:disabled)";
const WIDTH = 660;

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  icon?: IconName;
  children: ReactNode;
  /** The buttons at the bottom, the main one last. */
  footer?: ReactNode;
  /** What stands before the buttons. */
  footnote?: ReactNode;
  width?: number;
  /** More classes, for a place and a size of its own. `width` has no default then. */
  className?: string;
  /**
   * What has the focus first, by a selector. Without one the box has it, and the first Tab goes to
   * the first control under the title.
   */
  start?: string;
  /** A small question: no bar and no cross, the title over the text. A screen reader reads both. */
  question?: boolean;
}

/** How each open dialog is closed, the topmost last. */
const closers: (() => void)[] = [];

/**
 * Escape closes the topmost dialog. Radix lets the one below listen until it is drawn again, a few
 * milliseconds after another opened over it, and would close that one.
 */
function closeTopmost(event: KeyboardEvent) {
  if (event.defaultPrevented) return;
  event.preventDefault();
  closers.at(-1)?.();
}

/**
 * A dialog that opened shows no ring until a key is pressed or the focus goes on (section 15.4), but
 * for a button it begins at: Enter would press it.
 */
const begun = ({ currentTarget }: { currentTarget: HTMLElement }) =>
  void delete currentTarget.dataset.fresh;

/**
 * While the box has the focus itself, Tab goes to the first control and Shift Tab to the last one.
 * The cross in the bar is not the first: nobody opens a dialog to close it.
 */
function goIn(event: Pressed<HTMLElement>) {
  const { currentTarget: box, target, key, shiftKey } = event;
  if (key !== "Tab" || target !== box) return;
  const controls = [...box.querySelectorAll<HTMLElement>(CONTROLS)].filter(
    (one) => one.tabIndex >= 0 && one.checkVisibility({ visibilityProperty: true }),
  );
  const next = shiftKey
    ? controls.at(-1)
    : (controls.find((one) => one.closest("header") === null) ?? controls[0]);
  if (!next) return;
  event.preventDefault();
  next.focus({ focusVisible: true } as FocusOptions);
}

/** A box over the window. The focus stays in it, Escape closes it, and the focus goes back. */
export function Dialog({
  open,
  onClose,
  title,
  icon,
  children,
  footer,
  footnote,
  width,
  className,
  start,
  question = false,
}: DialogProps) {
  const before = useRef<Element | null>(null);
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });
  useLayoutEffect(() => {
    if (!open) return;
    const closer = () => close.current();
    closers.push(closer);
    return () => void closers.splice(closers.indexOf(closer), 1);
  }, [open]);
  return (
    <Radix.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Radix.Portal>
        <Radix.Overlay className="ui-veil" />
        <Radix.Content
          className={names("ui-dialog", question && "ui-dialog-question", className)}
          style={{ width: width ?? (className || question ? undefined : WIDTH) }}
          {...(question ? {} : { "aria-describedby": undefined })}
          onEscapeKeyDown={closeTopmost}
          onOpenAutoFocus={(event) => {
            before.current = document.activeElement;
            event.preventDefault();
            const box = event.currentTarget as HTMLElement;
            // Enter must not press a button nobody chose.
            const first = start ? box.querySelector<HTMLElement>(start) : null;
            (first ?? box).focus({ focusVisible: isByKeys() });
            if (!first?.matches("button")) box.dataset.fresh = "";
          }}
          onFocusCapture={begun}
          onKeyDownCapture={begun}
          onKeyDown={goIn}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            goBack(before.current);
          }}
        >
          {question ? (
            <div className="ui-dialog-body">
              <Radix.Title>{title}</Radix.Title>
              <Radix.Description asChild>
                <div>{children}</div>
              </Radix.Description>
            </div>
          ) : (
            <>
              {/* The bar of the box, not that of the window. */}
              <header role="presentation">
                {icon && <Icon name={icon} size={16} />}
                <Radix.Title>{title}</Radix.Title>
                <IconButton icon="x" size={15} label={t("parts.dialog.close")} onClick={onClose} />
              </header>
              <div className="ui-dialog-body">{children}</div>
            </>
          )}
          {(footer || footnote) && (
            <footer role="presentation">
              {footnote && <p>{footnote}</p>}
              {footer}
            </footer>
          )}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}
