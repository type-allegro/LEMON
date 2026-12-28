// Connecting, disconnecting and signing in, for the setup and the settings (docs/desktop.md chapter
// 4, 13, 14.4). The main process does it and answers with the agents as they are then.
import { useEffect, useRef } from "react";
import { create } from "zustand";
import type { ActionName, AgentState, ConnectResult } from "../../../shared/bridge.ts";
import type { Tool } from "../../../shared/journal.ts";
import { act } from "../../bridge.ts";
import { share } from "../../state/share.ts";
import { useShell } from "../../state/shell.ts";

export interface Connecting {
  /** What is written now. Nothing else is begun meanwhile. */
  doing: { what: "connect" | "disconnect"; agents: readonly Tool[] } | null;
  /** The agents are looked at again. */
  looking: boolean;
  /** The files that could not be written, each until its agent is tried again. */
  failed: ConnectResult["failed"];
  /** Why the last press did nothing, and for which agents. */
  refused: { agents: readonly Tool[]; message: string } | null;
}

export const useConnecting = create<Connecting>(() => ({
  doing: null,
  looking: false,
  failed: [],
  refused: null,
}));
const put = (change: Partial<Connecting>) => useConnecting.setState(change);

/** Counts what was written: a look that began before does not know of it. */
let written = 0;

/** False when a file could not be written, or when it was not begun. */
async function change(what: "connect" | "disconnect", agents: readonly Tool[]): Promise<boolean> {
  const { doing, failed } = useConnecting.getState();
  if (doing || agents.length === 0) return false;
  const others = failed.filter((one) => !agents.includes(one.agent));
  put({ doing: { what, agents }, failed: others, refused: null });
  const reply = await act({ do: what, agents: [...agents] });
  written += 1;
  if (!reply.ok) {
    put({ doing: null, refused: { agents, message: reply.error.message } });
    return false;
  }
  const result: ConnectResult | null = reply.result;
  if (result) useShell.setState({ agents: result.agents });
  const met = result?.failed ?? [];
  put({ doing: null, failed: [...others, ...met] });
  return met.length === 0;
}

export const connect = (agents: readonly Tool[]): Promise<boolean> => change("connect", agents);
export const disconnect = (agents: readonly Tool[]): Promise<boolean> =>
  change("disconnect", agents);

async function outside(what: Extract<ActionName, "signIn" | "install">, agent: Tool) {
  put({ refused: null });
  const reply = await act({ do: what, agent });
  if (!reply.ok) put({ refused: { agents: [agent], message: reply.error.message } });
}
/** Opens the agent's own sign-in in a terminal. When it ends the window does not hear of it. */
export const signIn = (agent: Tool): Promise<void> => outside("signIn", agent);
export const howToInstall = (agent: Tool): Promise<void> => outside("install", agent);

export async function lookAgain(): Promise<void> {
  if (useConnecting.getState().looking) return;
  put({ looking: true });
  const before = written;
  const reply = await act({ do: "agents" });
  put({ looking: false });
  if (!reply.ok) return put({ refused: { agents: [], message: reply.error.message } });
  const agents: AgentState[] | null = reply.result;
  if (agents && before === written) useShell.setState({ agents });
}

/** Looks when the page comes, and when the person comes back from the sign-in or from Codex. */
export function useLook(): void {
  useEffect(() => {
    void lookAgain();
    return useShell.subscribe((now, before) => {
      if (now.focused && !before.focused) void lookAgain();
    });
  }, []);
}

/** The agents, each the same object as long as nothing of it changed. */
export function useAgents(): readonly AgentState[] | null {
  const agents = useShell((shell) => shell.agents);
  const last = useRef(agents);
  last.current = agents && share(last.current ?? undefined, agents);
  return last.current;
}
