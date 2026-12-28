// A row that opens something takes itself off the screen, and the focus with it. It goes to the tab
// of the properties then (docs/desktop.md section 15.4), not to nowhere.
import { useEffect } from "react";

let left = false;

/** For a row whose press shows other properties. */
export const opens = (open: () => void) => (): void => {
  left = true;
  open();
};

/** `shown`: what the properties are about. */
export function useLanding(shown: unknown): void {
  useEffect(() => {
    if (!left) return;
    left = false;
    if (document.activeElement !== document.body) return;
    document
      .querySelector<HTMLElement>('[role="tab"][aria-selected="true"][id$="-tab-properties"]')
      ?.focus();
  }, [shown]);
}
