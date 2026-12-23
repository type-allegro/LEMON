// When the hooks of an agent run (docs/extension.md sections 4.6 and 19.4): Codex runs LEMON's hooks
// once the person trusts them, and Cursor once it has read its hooks file. Until the first hook after
// Connect arrives the session window says what to do (../codexTrust.ts, ./cursorReload.ts).
//
// The time of Connect and the time of a hook are both of the machine the agent runs on: the
// extension runs there too, reads the time of Connect from the file system, and asks the host of
// that machine, which keeps the time each hook wrote into its own document.
import { stat } from "node:fs/promises";
import * as vscode from "vscode";
import type { Lemon } from "../extension";
import type { HooksHeard, Session } from "../shared/journal";
import { recordPath } from "./restore";

/**
 * When Connect last wrote LEMON's hooks into `file` (Unix ms), from Connect's own record of it.
 * Another program can write the same file at any time, so the file's time is only for hooks that
 * have no record.
 */
export async function connectedAt(root: string, tool: string, file: string): Promise<number> {
  const written = await stat(recordPath({ root, tool }, file)).catch(() => stat(file));
  return Math.floor(written.mtimeMs);
}

type Asked = { call(method: string, params: object, timeoutMs?: number): Promise<unknown> };

/** When the newest hook of `agent` ran (Unix ms), or null while none has. */
export async function hookHeard(lemon: Lemon, agent: keyof HooksHeard): Promise<number | null> {
  // The contract 1 facade does not name these methods of contract 2.
  const journal = lemon.service.journal as unknown as Asked | null;
  if (!journal) return null;
  const { hooks } = (await journal.call("journal.status", {}, 8000)) as { hooks?: HooksHeard };
  if (hooks) return hooks[agent];
  // A host from before the field: the newest session that a hook of the agent opened.
  const times: number[] = [];
  for (const { workspace } of lemon.service.stateList()) {
    if (!workspace) continue;
    const { sessions } = (await journal.call(
      "journal.sessions",
      { workspace: workspace.id, limit: 50 },
      8000,
    )) as { sessions: Session[] };
    for (const s of sessions) if (s.tool === agent && s.origin === "hook") times.push(s.updated);
  }
  return times.length ? Math.max(...times) : null;
}

const EVERY_MS = 5000;

export interface Watch {
  /** Looks now, whatever the last look was. */
  now(): Promise<void>;
  dispose(): void;
}

/**
 * Runs `look` when the journal changes, at most every 5 s; what changes in between is not lost. The
 * first hook can come from a folder that is not open here, and the service tells nothing of it, so
 * coming back to this window looks too.
 */
export function watchHooks(lemon: Lemon, what: string, look: () => Promise<void>): Watch {
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let looking = Promise.resolve();
  const run = (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = null;
    last = Date.now();
    looking = looking.then(look).catch((error: unknown) => {
      lemon.log.line(`${what} failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    return looking;
  };
  const soon = () => {
    if (timer) return;
    const wait = last + EVERY_MS - Date.now();
    if (wait <= 0) void run();
    else {
      timer = setTimeout(() => void run(), wait);
      timer.unref?.();
    }
  };
  const changes = lemon.service.onDidChange(soon);
  const focus = vscode.window.onDidChangeWindowState((state) => {
    if (state.focused) soon();
  });
  return {
    now: run,
    dispose: () => {
      if (timer) clearTimeout(timer);
      timer = null;
      changes.dispose();
      focus.dispose();
    },
  };
}
