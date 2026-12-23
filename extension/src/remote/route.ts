// The host a tab talks to (docs/extension.md section 15.4): desktop's Changes, Impact, Revert and
// Run tabs read and write over the remote connection, every other tab through this computer's
// host. Either host re-validates each request. While desktop's link is down a desktop tab keeps
// what it loaded, shows its writes off, and sends no write that arrives anyway.
import { hostRpc } from "../changes/validate";
import { HostError } from "../client";
import type { Lemon } from "../extension";
import { activeRemote, isAway, onDidChangeRemote, REMOTE_HOST } from "./index";
import { RemoteError } from "./link";
import { notify } from "../notify";

export { isAway, onDidChangeRemote };

/** Whether `host` is desktop. */
export function onDesktop(host: string | undefined): boolean {
  return host === REMOTE_HOST;
}

/**
 * Calls `method` on the tab's host. A desktop call while the link is down rejects at once as
 * `away`; a write that was on its way when the link dropped is replayed once after the next hello.
 */
export async function hostCall<R>(
  lemon: Lemon,
  host: string,
  method: string,
  params: Record<string, unknown>,
  timeoutMs?: number,
): Promise<R> {
  if (!onDesktop(host)) return hostRpc<R>(lemon.service, lemon.l10n, method, params, timeoutMs);
  const remote = activeRemote();
  if (!remote) throw new Error(lemon.l10n.t("remote.retry.none"));
  return (await remote.client().call(method, params, timeoutMs)) as R;
}

/**
 * Whether the host refused params it does not know, as an older one does: whole and with no code,
 * which every refusal a person can meet has.
 */
export function unknownToHost(error: unknown): boolean {
  if (error instanceof HostError)
    return error.answered && error.kind === "invalid" && error.code === null;
  return (
    error instanceof RemoteError &&
    error.answered &&
    error.kind === "invalid" &&
    error.data.coded === undefined
  );
}

/** Whether the tab's host can be asked at all: this computer's host connected, desktop paired. */
export function hostKnown(lemon: Lemon, host: string): boolean {
  return onDesktop(host) ? activeRemote() !== null : Boolean(lemon.service.client);
}

/** Desktop's link is not connected: its tabs keep what they loaded and their writes are off. */
export function linkDown(host: string): boolean {
  return onDesktop(host) && activeRemote()?.link.state !== "connected";
}

/** desktop's fingerprint, for the confirmations that name it. */
export function desktopFingerprint(): string {
  return activeRemote()?.fingerprint ?? "";
}

/** How often a desktop tab reads again while desktop keeps telling something new. */
export const NEWS_MS = 1000;

/**
 * Runs `listener` when desktop has news for its tabs: a change of its link, its workspaces, its
 * sessions or its events. A change of the link's state runs it at once, the rest at most once per
 * `NEWS_MS` and once more after the last of them.
 */
export function onDesktopNews(listener: () => void): { dispose(): void } {
  let state = activeRemote()?.link.state;
  let ran = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const run = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    ran = Date.now();
    listener();
  };
  const news = onDidChangeRemote(() => {
    const now = activeRemote()?.link.state;
    const left = ran + NEWS_MS - Date.now();
    if (now !== state || left <= 0) {
      state = now;
      run();
    } else timer ??= setTimeout(run, left);
  });
  return {
    dispose: () => {
      news.dispose();
      if (timer) clearTimeout(timer);
    },
  };
}

/** The tab title, naming desktop for a desktop tab. */
export function hostTitle(lemon: Lemon, host: string, title: string): string {
  return onDesktop(host) ? lemon.l10n.t("remote.tabTitle", { title }) : title;
}

/** Refuses a write of a desktop tab while the link is down, and says so. True when refused. */
export function refusedWhileDown(lemon: Lemon, host: string): boolean {
  if (!linkDown(host)) return false;
  void notify.warning(lemon.l10n.t("remote.writesOff"));
  return true;
}

/** After a desktop write rejected as `away`: it was on its way and is checked when desktop is back. */
export function sentAsDropped(lemon: Lemon): void {
  void notify.info(lemon.l10n.t("remote.sentUncertain"));
}
