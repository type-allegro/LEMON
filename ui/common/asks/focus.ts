// Where the focus goes after an answer (docs/desktop.md section 15.4): to the next card, and to the
// map when none is left. It never goes to a request that came by itself.
import { useData } from "../../state/data.ts";
import { runCommand } from "../../state/keys.ts";

/** For the ref of what a press has just brought on screen. */
export const focusWhenMade = (element: HTMLElement | null): void => element?.focus();

const rowOf = (request: string) =>
  document
    .querySelector(`.asks-row [data-request="${CSS.escape(request)}"]`)
    ?.closest<HTMLElement>("[data-row]");

function go(answered: string, isBeside = false): void {
  // The cards are drawn by then.
  setTimeout(() => {
    const now = document.activeElement;
    // The person went on somewhere else, or answered from there with the keys.
    if (now && now !== document.body && !now.closest(".asks")) return;
    const card = document.querySelector<HTMLElement>(".asks-card");
    if (card && card.dataset.request !== answered) return card.focus();
    const row = isBeside && rowOf(answered);
    if (row) return row.focus();
    if (runCommand("focus.map")) return;
    const regions = [...document.querySelectorAll<HTMLElement>("[data-region]")];
    regions.find((region) => !region.querySelector(".asks"))?.focus();
  });
}

/** Waits until the answered request is over: the host's answer may come before the news of it. */
export function goOnAfter(request: string): void {
  const isOpen = () =>
    useData.getState().requests.some(({ id, state }) => id === request && state === "open");
  if (!isOpen()) return go(request);
  const stop = useData.subscribe(() => {
    if (isOpen()) return;
    stop();
    go(request);
  });
}

/** After `Later`: the next card, or the row the request became. */
export const goOnBeside = (request: string): void => go(request, true);
