import { act, cleanup, render } from "@testing-library/react";
import { afterEach } from "vitest";
import type { FromWebview, KeyCommand, SessionWindowState } from "../../src/shared/messages";
import type { PageApi, PageSignal } from "../App";
import { setCatalog, type Language } from "../l10n";
import { foldersReady } from "./fixture";
import { SessionPage } from "./SessionPage";

afterEach(cleanup);

// The extension sends one catalog merged from every area (section 6.13), so the session page
// can show the map, approval and other areas' strings it mounts.
const merge = (files: Record<string, Record<string, string>>) =>
  Object.assign({}, ...Object.values(files));
const english = merge(
  import.meta.glob<Record<string, string>>("../l10n/*.en.json", { eager: true, import: "default" }),
);
const korean = merge(
  import.meta.glob<Record<string, string>>("../l10n/*.ko.json", { eager: true, import: "default" }),
);

/**
 * `state` as the page sees it once every folder was asked about: a Run can start there. A state that
 * holds answers of its own stays as it is.
 */
const answered = (state: SessionWindowState) => (state.runReady ? state : foldersReady(state));

/** Two animation frames of the page and one after them: it has said what it painted (section 5.5). */
export const painted = () =>
  act(async () => {
    for (let frame = 0; frame < 3; frame += 1)
      await new Promise((drawn) => requestAnimationFrame(drawn));
  });

/** `keys` are the key labels the extension sends with init (`Alt+A`), none by default. */
export function mountSession(
  state: SessionWindowState,
  { keys = {} }: { keys?: Record<string, string> } = {},
) {
  const posted: FromWebview[] = [];
  let saved: unknown;
  const api: PageApi = {
    postMessage: (message) => {
      posted.push(message);
    },
    getState: () => saved,
    setState: (value) => {
      saved = value;
      return value;
    },
  };
  const listeners = new Set<(signal: PageSignal) => void>();
  const subscribe = (listener: (signal: PageSignal) => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  setCatalog("en", english, keys);
  let shown = state;
  const page = render(
    <SessionPage state={answered(state)} api={api} language="en" subscribe={subscribe} />,
  );
  let loads = 0;
  return {
    ...page,
    posted,
    key: (command: KeyCommand) =>
      act(() => {
        for (const listener of listeners) listener({ type: "key", command });
      }),
    /** Sends a `focus` or `key` message, as the extension does. */
    signal: (signal: PageSignal) =>
      act(() => {
        for (const listener of listeners) listener(signal);
      }),
    /** Shows a newer state, as the extension's next `state` message does. */
    update: (next: SessionWindowState) => {
      shown = next;
      page.rerender(
        <SessionPage state={answered(next)} api={api} language="en" subscribe={subscribe} />,
      );
    },
    /** Loads the page again with what it kept (`setState`), as a reload of the window does. */
    reload: (next: SessionWindowState) => {
      shown = next;
      loads += 1;
      page.rerender(
        <SessionPage
          key={loads}
          state={answered(next)}
          api={api}
          language="en"
          subscribe={subscribe}
        />,
      );
    },
    language: (language: Language) => {
      // Like the extension's catalog(): English first, the language's own messages over it.
      setCatalog(language, language === "ko" ? { ...english, ...korean } : english, keys);
      page.rerender(
        <SessionPage state={answered(shown)} api={api} language={language} subscribe={subscribe} />,
      );
    },
  };
}
