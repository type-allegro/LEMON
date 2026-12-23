// Whether an isolated Run can start in a folder (docs/extension.md sections 6.5, 7.5 and 14.7): one
// answer for every place that offers one, from the host that holds the folder.
import { useEffect, useRef } from "react";
import type { SessionWindowState } from "../../src/shared/messages";
import { t, tc } from "../l10n";

/** Why no Run can start in the folder, or that its host has not said yet. */
export interface RunOff {
  text: string;
  asking: boolean;
}

/** What the page says while the host is asked about the folder. */
export const askingHost = (host: string): RunOff => ({
  text: t(host === "local" ? "run.ready.asking.local" : "run.ready.asking.desktop"),
  asking: true,
});

/** Null when a Run can start in the folder, or when its host leaves that to the start itself. */
export function runOff(state: SessionWindowState, host: string, workspace: string): RunOff | null {
  const answer =
    state.runReady?.find((item) => item.host === host && item.workspace === workspace)?.answer ??
    "asking";
  if (answer === "yes" || answer === "unknown") return null;
  return answer === "asking" ? askingHost(host) : { text: tc(answer), asking: false };
}

/**
 * Asks about the chosen folder, and again when the person comes back to the page: git may have come
 * to it, or its first commit. `workspace` is undefined while none is chosen or its host is away.
 */
export function useRunReady(
  host: string,
  workspace: string | undefined,
  ask: ((host: string, workspace: string) => void) | undefined,
): void {
  const latest = useRef(ask);
  useEffect(() => {
    latest.current = ask;
  });
  useEffect(() => {
    if (workspace === undefined) return;
    const question = () => latest.current?.(host, workspace);
    question();
    window.addEventListener("focus", question);
    return () => window.removeEventListener("focus", question);
  }, [host, workspace]);
}
