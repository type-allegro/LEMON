// The Codex trust notice (docs/extension.md section 19.4): Codex runs a hook only after the person
// trusts it, so a connected Codex whose hooks never arrived says what to do.
//
// - The banner: from Connect Codex until the first hook document of a Codex session arrives from
//   this machine. `Done` hides it until Connect Codex runs again.
// - `hooksMissing`: the host flags a Codex session it sees without a hook event for 60 s; the
//   header of that session says so, with `Copy /hooks` (extension/webview/session/HeaderNotes.tsx).
// - The Connect quick pick and the start screen show Codex as needing attention until the first
//   hook arrives.
//
// The state is pure (`CodexTrust`); `registerCodexTrust` feeds it from the user's hooks file and the
// host (./connect/heard.ts), and owns the two actions. The session window reads the banner through
// `codexTrustBanner`; the quick pick and the start screen say how a connected Codex stands through
// `codexTrustStatus`.
import { readFile } from "node:fs/promises";
import * as vscode from "vscode";
import { codexStatus } from "./connect/codex";
import { connectedAt, hookHeard, type Watch, watchHooks } from "./connect/heard";
import type { Lemon } from "./extension";
import type { Localizer } from "./format";
import { globalState } from "./memento";
import { notify } from "./notify";
import { codexHooksFile } from "./paths";
import type { Coded, Tool } from "./shared/journal";

export const COPY_COMMAND = "lemon.copyHooksCommand";
export const DONE_COMMAND = "lemon.codexTrustDone";
/** What the person types in Codex. */
export const HOOKS_TEXT = "/hooks";

/** A banner of the session window (`SessionState.banners`, section 6.3). Its last action is its Done. */
export interface Banner {
  id: string;
  text: Coded;
  actions: { label: Coded; command: string }[];
}

/** What closing the banner `id` runs: its Done. Undefined for a banner the row does not hold. */
export function doneCommand(banners: readonly Banner[], id: string): string | undefined {
  return banners.find((banner) => banner.id === id)?.actions.at(-1)?.command;
}

/** Where the state is kept between runs: a `vscode.Memento` is one. */
export interface Store {
  get<T>(key: string, fallback: T): T;
  update(key: string, value: unknown): Thenable<void> | void;
}

const SEEN_KEY = "lemon.codexTrust.seenFor";
const DONE_KEY = "lemon.codexTrust.doneFor";

/** A sentence of this module in the chosen language, with its code for a webview catalog. */
function say(l: Localizer, code: string): Coded {
  return { code, args: {}, text: l.t(code) };
}

export class CodexTrust {
  private connectedAt: number | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: Store,
    private readonly l: Localizer,
  ) {}

  onDidChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  private fire(): void {
    for (const listener of [...this.listeners]) listener();
  }

  /**
   * When Connect Codex last wrote LEMON's hooks (Unix ms), or null while Codex is not connected. A
   * newer time is a new Connect: the notice shows again.
   */
  connected(at: number | null): void {
    if (at === this.connectedAt) return;
    this.connectedAt = at;
    this.fire();
  }

  /**
   * The newest hook of Codex on this machine ran at `at`: the first one after Connect ends the wait,
   * whichever session it is of and whatever channel told that session first.
   */
  heard(at: number | null): void {
    if (!this.waiting || at === null || at < (this.connectedAt ?? 0)) return;
    void this.store.update(SEEN_KEY, this.connectedAt);
    this.fire();
  }

  /** `Done`: hides the banner until Connect Codex runs again. */
  done(): void {
    if (this.connectedAt === null) return;
    void this.store.update(DONE_KEY, this.connectedAt);
    this.fire();
  }

  /** Connected, and no hook has arrived since. */
  get waiting(): boolean {
    const at = this.connectedAt;
    return at !== null && this.store.get<number>(SEEN_KEY, 0) < at;
  }

  /** The banner is shown while the wait lasts and `Done` has not been pressed for this Connect. */
  get shown(): boolean {
    const at = this.connectedAt;
    return this.waiting && at !== null && this.store.get<number>(DONE_KEY, 0) < at;
  }

  banner(): Banner | null {
    if (!this.shown) return null;
    return {
      id: "codexTrust",
      text: say(this.l, "codexTrust.banner"),
      actions: [
        { label: say(this.l, "codexTrust.copy"), command: COPY_COMMAND },
        { label: say(this.l, "codexTrust.done"), command: DONE_COMMAND },
      ],
    };
  }

  /** What a connected Codex waits for, or null when nothing needs attention. */
  status(): Coded | null {
    return this.waiting ? say(this.l, "codexTrust.status") : null;
  }

  connectStatus(): string | null {
    return this.status()?.text ?? null;
  }
}

let active: CodexTrust | null = null;

/** The banner the session window shows now, or null. */
export function codexTrustBanner(): Banner | null {
  return active?.banner() ?? null;
}

/**
 * What an agent whose hooks are written still needs from the person, or null: Codex runs none of
 * them until the person trusts them. Every place that lists the agents says it (section 19.4).
 */
export function codexTrustStatus(tool: Tool, connected: boolean): Coded | null {
  return tool === "codex" && connected ? (active?.status() ?? null) : null;
}

/** Tells the window and the quick pick when the notice changes. */
export function onDidChangeCodexTrust(listener: () => void): { dispose(): void } {
  return active ? active.onDidChange(listener) : { dispose: () => undefined };
}

/** Looks at the hooks file and the host now, before something shows how Codex stands. */
export async function lookAtCodexTrust(): Promise<void> {
  await watching?.now();
}

let watching: Watch | null = null;

export function registerCodexTrust(lemon: Lemon): vscode.Disposable[] {
  const trust = new CodexTrust(globalState(lemon.context), lemon.l10n);
  active = trust;
  const watch = watchHooks(lemon, "Codex trust check", async () => {
    const file = codexHooksFile();
    const text = await readFile(file, "utf8").catch(() => null);
    trust.connected(
      codexStatus(text) === "connected"
        ? await connectedAt(lemon.service.currentRoot(), "codex", file)
        : null,
    );
    if (trust.waiting) trust.heard(await hookHeard(lemon, "codex"));
  });
  watching = watch;
  void watch.now();
  return [
    new vscode.Disposable(() => {
      watch.dispose();
      if (watching === watch) watching = null;
      if (active === trust) active = null;
    }),
    vscode.commands.registerCommand(COPY_COMMAND, async () => {
      await vscode.env.clipboard.writeText(HOOKS_TEXT);
      void notify.info(lemon.l10n.t("codexTrust.copied"));
    }),
    vscode.commands.registerCommand(DONE_COMMAND, () => trust.done()),
  ];
}
