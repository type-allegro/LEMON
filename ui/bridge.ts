// The page's side of shared/bridge.ts. Nothing else in the renderer reaches the main process.
import type { Action, ActionName, ActionResult, Bridge, Reply } from "../shared/bridge.ts";
import type { LemonMethod, Params, Result } from "../shared/host.ts";

declare global {
  interface Window {
    lemonade: Bridge;
  }
}

/** Why something was not done, in the person's language. */
export type Problem = Extract<Reply, { ok: false }>["error"];
export type Answer<T> = { ok: true; result: T } | { ok: false; error: Problem };

/** Asks the host. The types are those of shared/host.ts; the main process checks the name again. */
export const askHost = <M extends LemonMethod>(
  method: M,
  params: Params<M>,
): Promise<Answer<Result<M>>> =>
  window.lemonade.call(method, params as Record<string, unknown>) as Promise<Answer<Result<M>>>;

/** Asks the window's own program for one of its actions. */
export const act = <N extends ActionName>(
  action: Extract<Action, { do: N }>,
): Promise<Answer<ActionResult<N>>> =>
  window.lemonade.act(action) as Promise<Answer<ActionResult<N>>>;

export const onEvent: Bridge["on"] = (listener) => window.lemonade.on(listener);
