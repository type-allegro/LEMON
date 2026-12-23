// The Cursor reload notice (docs/extension.md section 4.6). Cursor reads `~/.cursor/hooks.json` when
// its file watcher sees the change; a window that was open and whose watcher missed it runs without
// LEMON's hooks until it is reloaded, and nothing tells LEMON so. The banner row of the session
// window therefore says it after Connect Cursor wrote its hooks, until the first hook of Cursor
// arrives. `Done`, the close button and `Reload Window` take it back too, each for good: only the
// next Connect that writes hooks shows it again.
//
// `Reload Window` reloads the window it is in, so it is there only when LEMON runs in Cursor itself.
import { readFile } from "node:fs/promises";
import * as vscode from "vscode";
import type { Banner, Store } from "../codexTrust";
import type { Lemon } from "../extension";
import type { Localizer } from "../format";
import { globalState } from "../memento";
import { cursorHooksFile } from "../paths";
import type { Coded } from "../shared/journal";
import { firstRunAgent } from "../window/hookFiles";
import { cursorStatus } from "./cursor";
import { connectedAt, hookHeard, type Watch, watchHooks } from "./heard";

export const RELOAD_COMMAND = "lemon.reloadForHooks";
export const RELOAD_DONE_COMMAND = "lemon.cursorReloadDone";

/** When the Connect the notice is about wrote Cursor's hooks, while the notice stands. */
const SINCE_KEY = "lemon.cursorReload.since";

export class CursorReload {
  constructor(
    private readonly store: Store,
    private readonly l: Localizer,
    private readonly inCursor: boolean,
    private readonly changed: () => void = () => undefined,
  ) {}

  /** The time of that Connect, or null while there is no notice. */
  get since(): number | null {
    return this.store.get<number | null>(SINCE_KEY, null);
  }

  /** Connect wrote new hooks for Cursor at `at` (Unix ms). */
  async connected(at: number): Promise<void> {
    await this.set(at);
  }

  /** The newest hook of Cursor ran at `at`: one after Connect shows that Cursor has read them. */
  async heard(at: number | null): Promise<void> {
    if (at !== null && this.since !== null && at >= this.since) await this.end();
  }

  /** Takes the notice back for good. Resolves once that is stored: a reload may follow. */
  async end(): Promise<void> {
    if (this.since !== null) await this.set(null);
  }

  private async set(since: number | null): Promise<void> {
    const stored = this.store.update(SINCE_KEY, since ?? undefined);
    this.changed();
    await stored;
  }

  banner(): Banner | null {
    if (this.since === null) return null;
    const say = (code: string): Coded => ({ code, args: {}, text: this.l.t(code) });
    const done = { label: say("connect.cursorReload.done"), command: RELOAD_DONE_COMMAND };
    const reload = { label: say("connect.cursorReload.reload"), command: RELOAD_COMMAND };
    return {
      id: "cursorReload",
      text: say("connect.cursorReload.text"),
      actions: this.inCursor ? [reload, done] : [done],
    };
  }
}

let active: { notice: CursorReload; watch: Watch } | null = null;
const listeners = new Set<() => void>();

/** The banner the session window shows now, or null. */
export function cursorReloadBanner(): Banner | null {
  return active?.notice.banner() ?? null;
}

/** Tells the window when the notice changes. */
export function onDidChangeCursorReload(listener: () => void): { dispose(): void } {
  listeners.add(listener);
  return { dispose: () => listeners.delete(listener) };
}

/** Connect Cursor wrote its hooks into `file`. */
export async function cursorHooksWritten(root: string, file: string): Promise<void> {
  if (!active) return;
  await active.notice.connected(await connectedAt(root, "cursor", file));
  void active.watch.now();
}

/** Looks at Cursor's hooks and the host now, for instance after Disconnect. */
export async function lookAtCursorHooks(): Promise<void> {
  await active?.watch.now();
}

export function registerCursorReload(lemon: Lemon): vscode.Disposable[] {
  const notice = new CursorReload(
    globalState(lemon.context),
    lemon.l10n,
    firstRunAgent(vscode.env.appName) === "cursor",
    () => {
      for (const listener of [...listeners]) listener();
    },
  );
  const watch = watchHooks(lemon, "Cursor hooks check", async () => {
    if (notice.since === null) return;
    // Disconnected, or the hooks were taken out by hand: there is nothing to load.
    const text = await readFile(cursorHooksFile(), "utf8").catch(() => null);
    if (cursorStatus(text) !== "connected") await notice.end();
    else await notice.heard(await hookHeard(lemon, "cursor"));
  });
  const mine = { notice, watch };
  active = mine;
  return [
    new vscode.Disposable(() => {
      watch.dispose();
      if (active === mine) active = null;
    }),
    vscode.commands.registerCommand(RELOAD_COMMAND, async () => {
      await notice.end();
      await vscode.commands.executeCommand("workbench.action.reloadWindow");
    }),
    vscode.commands.registerCommand(RELOAD_DONE_COMMAND, () => notice.end()),
  ];
}
