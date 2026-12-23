// The keys of a LEMON tab just opened (docs/extension.md section 6.10).
//
// VS Code focuses the frame of a new webview before the frame has loaded, and loading takes the
// focus away again (VS Code 1.147): the keys then go to the LEMON page that had them before, which
// is hidden by now, and do nothing. A click into the page helps; a person who works from the
// keyboard has none. So the tab takes the focus once more when its page says that it runs.
import type * as vscode from "vscode";

/** A page that took longer to load is not given the focus: the person may have gone on elsewhere. */
export const FOCUS_WITHIN_MS = 3_000;

/** Gives the keys to `panel`, opened with the focus just now, once its page says `ready`. */
export function focusOnceReady(panel: vscode.WebviewPanel): void {
  const opened = Date.now();
  const subscriptions: vscode.Disposable[] = [];
  const stop = () => {
    for (const subscription of subscriptions.splice(0)) subscription.dispose();
  };
  subscriptions.push(
    panel.webview.onDidReceiveMessage((message: unknown) => {
      if ((message as { type?: unknown } | null)?.type !== "ready") return;
      stop();
      if (panel.active && Date.now() - opened <= FOCUS_WITHIN_MS) panel.reveal(undefined, false);
    }),
    panel.onDidDispose(stop),
  );
}
