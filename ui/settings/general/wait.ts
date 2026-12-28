// How long the host keeps a request of Codex before Codex asks in its own terminal (`app.settings`,
// docs/desktop.md sections 7.6 and 14.4). It is the host's setting, not the window's.
import { useRef, useState } from "react";
import type { HostSettings } from "../../../shared/app.ts";
import { askHost } from "../../bridge.ts";
import { useLoaded } from "../../state/loaded.ts";

type Wait = HostSettings["codexWaitMs"];
export const WAITS = [30_000, 60_000, 120_000, 300_000] as const satisfies readonly Wait[];

const NOTHING = {};

export function useCodexWait() {
  const { data, again } = useLoaded("app.settings", NOTHING);
  /** What was pressed is shown at once, and stays when the host takes it. */
  const [chosen, setChosen] = useState<Wait | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  /** The arrow keys go over several. Only the answer to the last one counts. */
  const last = useRef(0);
  const choose = async (codexWaitMs: Wait) => {
    const turn = ++last.current;
    setChosen(codexWaitMs);
    setRefused(null);
    const reply = await askHost("app.settings", { codexWaitMs, change: crypto.randomUUID() });
    if (turn !== last.current) return;
    again();
    if (reply.ok) return;
    setChosen(null);
    setRefused(reply.error.message);
  };
  return { value: chosen ?? data?.codexWaitMs ?? null, choose, refused };
}
