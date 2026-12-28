// Which request is open, and in which order the others stand below it (docs/desktop.md section 7.12).
import type { AppRequest } from "../../../shared/app.ts";

export interface Order {
  /** The one with a card; null when none can be answered here. */
  open: AppRequest | null;
  rows: AppRequest[];
}

/** Whether it can be answered in the window. In the terminal it has no buttons (section 7.6). */
export const isAnswerable = (request: AppRequest): boolean =>
  request.state === "open" && request.where !== "terminal";

/**
 * The oldest is open, unless the person opened another one. What is new stands last of those that
 * wait and what ended below them, so nothing moves under the pointer. `later` holds the results the
 * person put below the others (section 11.7).
 */
export function orderOf(
  requests: readonly AppRequest[],
  chosen: string | null,
  later: ReadonlySet<string>,
): Order {
  const isLater = (request: AppRequest) => Number(later.has(request.id));
  const waiting = requests
    .filter((request) => request.state === "open")
    .sort((a, b) => isLater(a) - isLater(b) || a.at - b.at);
  const ended = requests
    .filter((request) => request.state === "ended")
    .sort((a, b) => (a.ended?.at ?? 0) - (b.ended?.at ?? 0));
  const answerable = waiting.filter(isAnswerable);
  const open =
    answerable.find((request) => request.id === chosen) ??
    answerable.find((request) => !later.has(request.id)) ??
    null;
  return { open, rows: [...waiting, ...ended].filter((request) => request !== open) };
}
