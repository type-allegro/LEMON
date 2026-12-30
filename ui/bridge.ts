// The page's side of shared/bridge.ts. Nothing else in the renderer reaches the main process.
import type {
  Action,
  ActionName,
  ActionResult,
  Bridge,
  CallOptions,
  Reply,
} from "../shared/bridge.ts";
import type { LemonMethod, Params, Result } from "../shared/host.ts";

declare global {
  interface Window {
    lemonade: Bridge;
  }
}

/** Why something was not done, in the person's language. */
export type Problem = Extract<Reply, { ok: false }>["error"];
export type Answer<T> = { ok: true; result: T } | { ok: false; error: Problem };

/**
 * Where a request goes that names no computer itself: null for the host of this one, else the paired
 * computer, the parameters as its host knows them, and how its answer is brought back.
 */
export type Route = (
  method: string,
  params: Record<string, unknown>,
) =>
  | { computer: string; params: Record<string, unknown>; bring: (answer: unknown) => unknown }
  | { refused: Problem }
  | null;

let route: Route | null = null;
/** The page reads from what a request names where it goes (ui/state/route.ts). */
export const routeBy = (next: Route | null): void => {
  route = next;
};

/**
 * Asks a host. With `computer` it is the one of that paired computer, and the request is sent as it is.
 * Without it the request goes where the things it names are (docs/inside.md section 9.3): to this
 * computer's host, or to the one whose keys it holds. The types are those of shared/host.ts; the main
 * process checks the name again.
 */
export const askHost = <M extends LemonMethod>(
  method: M,
  params: Params<M>,
  options?: CallOptions,
): Promise<Answer<Result<M>>> => {
  const asked = params as Record<string, unknown>;
  const to = options?.computer === undefined && route ? route(method, asked) : null;
  if (!to) return window.lemonade.call(method, asked, options) as Promise<Answer<Result<M>>>;
  if ("refused" in to) return Promise.resolve({ ok: false, error: to.refused });
  return window.lemonade
    .call(method, to.params, { ...options, computer: to.computer })
    .then((reply) =>
      reply.ok ? { ok: true, result: to.bring(reply.result) as Result<M> } : reply,
    );
};

/** Asks the window's own program for one of its actions. */
export const act = <N extends ActionName>(
  action: Extract<Action, { do: N }>,
): Promise<Answer<ActionResult<N>>> =>
  window.lemonade.act(action) as Promise<Answer<ActionResult<N>>>;

export const onEvent: Bridge["on"] = (listener) => window.lemonade.on(listener);
