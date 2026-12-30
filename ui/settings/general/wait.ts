// How long the host keeps a request of Codex before Codex asks in its own terminal (`app.settings`,
// docs/desktop.md sections 7.6 and 14.4). It is the host's setting, not the window's. `Until I answer`
// needs a longer limit in Codex's entry, which Connect writes after the host took the value or another
// one for it (section 4.5).
import { useEffect, useRef, useState } from "react";
import type { HostSettings } from "../../../shared/app.ts";
import type { AgentState } from "../../../shared/bridge.ts";
import { askHost } from "../../bridge.ts";
import { t } from "../../l10n/index.ts";
import { useLoaded } from "../../state/loaded.ts";
import { whyNot } from "../../state/problem.ts";
import { useShell } from "../../state/shell.ts";
import { connect, useConnecting } from "../agents/connecting.ts";

export type Wait = HostSettings["codexWaitMs"];
/** The fixed times. */
export const WAITS = [30_000, 60_000, 120_000, 300_000, 540_000] as const satisfies readonly Wait[];
/** `Until I answer`. */
export const UNTIL_ANSWERED = 86_400_000 as const satisfies Wait;

const NOTHING = {};

// ---- the entry of Codex ---------------------------------------------------------------------

/** Null until the window knows its agents. */
const isCodexConnected = ({ agents }: { agents: readonly AgentState[] | null }): boolean | null =>
  agents && agents.some(({ agent, connected }) => agent === "codex" && connected !== "no");

/** Resolves when nothing is written any more: another page may connect or disconnect an agent. */
async function othersDone(): Promise<void> {
  while (useConnecting.getState().doing)
    await new Promise<void>((done) => {
      const stop = useConnecting.subscribe(({ doing }) => {
        if (doing) return;
        stop();
        done();
      });
    });
}

/** Has the entry written with the limit for the value the host has now. Says why when it was not. */
async function write(): Promise<string | null> {
  await othersDone();
  // Connect would undo that it was disconnected. The next Connect reads the value itself.
  if (!isCodexConnected(useShell.getState()) || (await connect(["codex"]))) return null;
  const { refused, failed } = useConnecting.getState();
  const file = failed.find(({ agent }) => agent === "codex");
  return (
    refused?.message ??
    (file ? t("settings.wait.failed", { path: file.path, reason: file.reason }) : null)
  );
}

let isWanted = false;
let writing: Promise<string | null> | null = null;
/** One at a time. A value that came meanwhile is written after it, and the last answer counts. */
function writeEntry(): Promise<string | null> {
  isWanted = true;
  writing ??= (async () => {
    let why: string | null = null;
    while (isWanted) {
      isWanted = false;
      why = await write();
    }
    writing = null;
    return why;
  })();
  return writing;
}

// ---- the row --------------------------------------------------------------------------------

export function useCodexWait() {
  const { data, again } = useLoaded("app.settings", NOTHING);
  const isConnected = useShell(isCodexConnected);
  /** What was pressed is shown at once, and stays when the host takes it. */
  const [chosen, setChosen] = useState<Wait | null>(null);
  /** The person chose `Until I answer` and reads what Codex asks then. */
  const [isAsked, setAsked] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  /** The arrow keys go over several. Only the answer to the last one counts. */
  const last = useRef(0);
  /** The value the host has, as far as it is known, and how many are on their way to it. */
  const host = useRef<Wait | null>(null);
  const open = useRef(0);
  useEffect(() => {
    if (open.current === 0 && data) host.current = data.codexWaitMs;
  }, [data]);

  const set = async (codexWaitMs: Wait) => {
    const turn = ++last.current;
    setAsked(false);
    setChosen(codexWaitMs);
    setRefused(null);
    open.current += 1;
    const reply = await askHost("app.settings", { codexWaitMs, change: crypto.randomUUID() });
    open.current -= 1;
    if (turn === last.current) again();
    if (!reply.ok) {
      if (turn !== last.current) return;
      setChosen(null);
      setRefused(whyNot(reply.error));
      return;
    }
    const before = host.current;
    host.current = codexWaitMs;
    if ((before === UNTIL_ANSWERED) === (codexWaitMs === UNTIL_ANSWERED)) return;
    const why = await writeEntry();
    if (turn === last.current) setRefused(why);
  };
  return {
    value: chosen ?? data?.codexWaitMs ?? null,
    refused,
    isConnected,
    isAsked: isAsked && isConnected === true,
    choose: (ms: Wait) => (ms === UNTIL_ANSWERED ? setAsked(true) : void set(ms)),
    use: () => void set(UNTIL_ANSWERED),
    cancel: () => setAsked(false),
  };
}
