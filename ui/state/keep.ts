// Sends the settings the person changed to the main process, which keeps them for the next start
// (docs/desktop.md section 10.3): one message at a time, and a drag of a divider as one change.
import type { AppSettings } from "../../shared/bridge.ts";
import { act } from "../bridge.ts";

/** A divider that is dragged, or a list that is scrolled, is kept this long after it stopped. */
export const KEEP_AFTER_MS = 250;

let waiting: Partial<AppSettings> = {};
let sending: Partial<AppSettings> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

/** The changes the main process does not know yet. They win over what it says meanwhile. */
export const notKept = (): Partial<AppSettings> => ({ ...sending, ...waiting });

function send(): void {
  clearTimeout(timer);
  timer = undefined;
  if (sending || Object.keys(waiting).length === 0) return;
  sending = waiting;
  waiting = {};
  void act({ do: "settings", change: sending }).finally(() => {
    sending = null;
    if (timer === undefined) send();
  });
}

/** `later` waits until the person stopped; everything else goes out at once. */
export function keep(change: Partial<AppSettings>, later = false): void {
  waiting = { ...waiting, ...change };
  if (!later) return send();
  clearTimeout(timer);
  timer = setTimeout(send, KEEP_AFTER_MS);
}

/** For a page that goes away. */
export const keepNow = (): void => send();
