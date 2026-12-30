// The main process's end of the bridge (docs/desktop.md section 10.2). Everything a page sends is
// checked before it is used, and a refusal is a value.
import { ipcMain } from "electron";
import type { BrowserWindow } from "electron";
import type { Action, ActionName, ActionResult, Reply } from "../../shared/bridge.ts";
import type { LemonMethod, Params } from "../../shared/host.ts";
import { computerIn } from "../computers/connection.ts";
import { AwayError } from "../computers/words.ts";
import { HostError } from "../host/client.ts";
import { actionOf } from "../life/actions.ts";
import { refused } from "../methods.ts";
import { trusted } from "./shell.ts";

/** What each action does. It answers what shared/bridge.ts says, or throws a sentence. */
export type Doing = {
  [N in ActionName]: (
    action: Extract<Action, { do: N }>,
  ) => ActionResult<N> | Promise<ActionResult<N>>;
};

export interface BridgeOptions {
  window: () => BrowserWindow | null;
  /** The page listens: it gets the state as it is. */
  onListen: () => void;
  /** The page has the question of a window that closes. */
  onHeard: () => void;
  /** `computer`: the paired one whose host is asked, null for the host of this one. */
  ask: (
    method: LemonMethod,
    params: Params<LemonMethod>,
    computer: string | null,
  ) => Promise<unknown>;
  doing: Doing;
}

const refuse = (kind: string, message: string): Reply => ({
  ok: false,
  error: { kind, message, code: null },
});

async function answer(work: () => unknown): Promise<Reply> {
  try {
    return { ok: true, result: (await work()) ?? null };
  } catch (error) {
    if (error instanceof HostError || error instanceof AwayError) {
      const { kind, message, code, args } = error;
      return { ok: false, error: { kind, message, code, args } };
    }
    return refuse("internal", error instanceof Error ? error.message : String(error));
  }
}

export function openBridge({ window, onListen, onHeard, ask, doing }: BridgeOptions): void {
  ipcMain.on("lemonade:listen", (event) => {
    if (trusted(window(), event)) onListen();
  });

  ipcMain.on("lemonade:heard", (event) => {
    if (trusted(window(), event)) onHeard();
  });

  ipcMain.handle("lemonade:call", (event, method: unknown, params: unknown, options: unknown) => {
    if (!trusted(window(), event)) return refuse("unsupported", "This page may not use the host.");
    const why = refused(method, params);
    if (why) return refuse(why, "The window may not ask the host for this.");
    const computer = computerIn(options);
    if (computer === undefined) return refuse("invalid", "The window names no paired computer.");
    return answer(() => ask(method as LemonMethod, params as Params<LemonMethod>, computer));
  });

  ipcMain.handle("lemonade:act", (event, sent: unknown) => {
    if (!trusted(window(), event))
      return refuse("unsupported", "This page may not use the window.");
    const action = actionOf(sent);
    if (!action) return refuse("invalid", "The window has no such action.");
    // One name and the action of that name: the compiler cannot see that they belong together.
    const act = doing[action.do] as (action: Action) => unknown;
    return answer(() => act(action));
  });
}
