// The editor tabs of LEMON's own pages (docs/extension.md sections 6.1 and 6.8). After a reload
// VS Code restores a tab only when it is shown: until then the extension has no panel for it, only
// its place in the tab groups.
import * as vscode from "vscode";

/** The view type of a webview tab; the tab groups API writes `mainThreadWebview-lemon.session`. */
function viewTypeOf(tab: vscode.Tab | undefined): string | null {
  const input = tab?.input as { viewType?: unknown } | undefined;
  return typeof input?.viewType === "string" ? input.viewType : null;
}

/** Whether a tab is one of LEMON's own: the session window, Project Map, Changes, Impact, Revert or Run. */
export function isLemonTab(tab: vscode.Tab | undefined): boolean {
  return /(^|-)lemon\.\w+$/.test(viewTypeOf(tab) ?? "");
}

/** The tabs of a view type, in the order of their groups. */
export function tabsOf(viewType: string): vscode.Tab[] {
  return (vscode.window.tabGroups?.all ?? [])
    .flatMap((group) => group.tabs)
    .filter((tab) => {
      const type = viewTypeOf(tab);
      return type === viewType || type?.endsWith(`-${viewType}`) === true;
    });
}

const GROUPS = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth"];
const RESTORE_MS = 10_000;
/** Focusing a group and opening its editor are two commands: one tab at a time runs them. */
let showing: Promise<unknown> = Promise.resolve();

/**
 * Shows a tab VS Code has not restored, which makes it restore it: the API has no call that shows a
 * tab of a webview, so its group takes the focus and opens the editor at its place. Resolves true
 * once `restored`, false when that did not happen: a tab that leaves the list meanwhile was the one
 * of a page just closed, and nobody waits for it.
 */
export async function showTab(tab: vscode.Tab, restored: () => boolean): Promise<boolean> {
  const type = viewTypeOf(tab) ?? "";
  const listed = tabsOf(type).length;
  const left = () => tabsOf(type).length < listed;
  const shown = showing.then(async () => {
    const place = GROUPS[tab.group.viewColumn - 1];
    const index = tab.group.tabs.indexOf(tab);
    if (!place || index < 0 || left()) return false;
    await vscode.commands.executeCommand(`workbench.action.focus${place}EditorGroup`);
    await vscode.commands.executeCommand("workbench.action.openEditorAtIndex", index);
    return true;
  });
  showing = shown.catch(() => undefined);
  if (!(await shown.catch(() => false))) return false;
  const until = Date.now() + RESTORE_MS;
  while (!restored()) {
    if (left() || Date.now() > until) return false;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return true;
}
