// What the host-down tests of the pages share (docs/extension.md section 6.10, G8-HOSTDOWN-1):
// the merged catalog the extension sends, a reach that does not answer, and the controls a Tab
// reaches in document order.
import type { FromWebview, HostReach } from "../src/shared/messages";
import type { PageApi, PageSignal } from "./App";
import { setCatalog, type Language } from "./l10n";

const merge = (files: Record<string, Record<string, string>>) =>
  Object.assign({}, ...Object.values(files)) as Record<string, string>;
const english = merge(
  import.meta.glob<Record<string, string>>("./l10n/*.en.json", { eager: true, import: "default" }),
);
const korean = merge(
  import.meta.glob<Record<string, string>>("./l10n/*.ko.json", { eager: true, import: "default" }),
);

/** The catalog of every area, as the extension's init sends it. */
export function useCatalog(language: Language = "en"): void {
  setCatalog(language, language === "ko" ? { ...english, ...korean } : english, {
    revert: "Ctrl+Enter",
    approve: "Alt+A",
  });
}

export const HOST_LOST_AT = Date.UTC(2026, 11, 18, 14, 10, 7);

/** The host does not answer since `HOST_LOST_AT`. */
export function downReach(change: Partial<HostReach> = {}): HostReach {
  return {
    state: "unreachable",
    since: HOST_LOST_AT,
    lastReached: HOST_LOST_AT,
    failure: null,
    ...change,
  };
}

/** A page API that keeps what the page posted. */
export function pageApi(): PageApi & { posted: FromWebview[] } {
  const posted: FromWebview[] = [];
  return {
    posted,
    postMessage: (message) => {
      posted.push(message);
    },
    getState: () => undefined,
    setState: () => undefined,
  };
}

/** A signal bus for `subscribe`, and a way to send a key. */
export function signals() {
  const listeners = new Set<(signal: PageSignal) => void>();
  return {
    subscribe: (listener: (signal: PageSignal) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    send: (signal: PageSignal) => {
      for (const listener of [...listeners]) listener(signal);
    },
  };
}

/** The controls a Tab reaches, in document order, outside what the page hides. */
export function tabStops(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      "button, input, textarea, select, summary, a[href], [tabindex]",
    ),
  ).filter(
    (node) =>
      !node.closest("[hidden]") &&
      !(node as HTMLButtonElement).disabled &&
      node.tabIndex >= 0 &&
      node.getAttribute("tabindex") !== "-1",
  );
}
