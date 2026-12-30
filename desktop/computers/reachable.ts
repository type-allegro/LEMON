// `Stay reachable` (docs/desktop.md section 10.9): what the host hears of the setting, and the start at
// sign-in, which shows nothing. No import from Electron.
import { randomUUID } from "node:crypto";
import type { HostState } from "../../shared/bridge.ts";
import { HostError } from "../host/client.ts";
import type { Presence } from "../host/lease.ts";
import type { AskHost } from "./computers.ts";

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Tells the host whether it stays when its window is gone. Returns whether it knows. A host that is not
 * there hears it when it is there again.
 */
export async function tellReachable(
  ask: AskHost,
  on: boolean,
  log: (line: string) => void,
): Promise<boolean> {
  try {
    await ask("pair.reachable", { on, change: `reachable-${randomUUID()}` });
    return true;
  } catch (error) {
    // A host from before pairing ends with its window, which is what is asked of it without the setting.
    const isOld = error instanceof HostError && error.answered && error.kind === "unsupported";
    if (on || !isOld) log(`The host was not told whether it stays reachable: ${said(error)}`);
    return false;
  }
}

/** The link of `host/link.ts`, as far as a start without a window needs it. */
export interface Link {
  readonly current: HostState;
  present(presence: Presence): void;
  start(): Promise<void>;
  call: AskHost;
  close(): Promise<void>;
}

/**
 * The start at sign-in: starts the host when none runs, tells it to stay, and lets go of it. Returns
 * whether the host is there and stays.
 */
export async function startReachable(link: Link, log: (line: string) => void): Promise<boolean> {
  // Nobody sees a request here, so no hook may wait for an answer.
  link.present({ visible: false, focused: false, project: null });
  try {
    await link.start();
    if (link.current.state !== "ready") {
      log("The host could not be started at sign-in.");
      return false;
    }
    return await tellReachable((method, params) => link.call(method, params), true, log);
  } finally {
    await link.close();
  }
}
