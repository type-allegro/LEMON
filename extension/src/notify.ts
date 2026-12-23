// The one way LEMON shows a notification or a dialog (docs/extension.md section 6.7). No other file
// calls vscode.window.show…Message (notify.test.ts).
import * as vscode from "vscode";
import { columns, keepWords, type Localizer } from "./format";

/**
 * What fits the one line of a notification without a button, in columns. VS Code gives that line
 * 354 px and cuts the rest with `…`, but wraps the text of a notification that has a button. The
 * widest of LEMON's own texts takes 7 px a column in the interface fonts of the three systems.
 */
const LINE = 50;

type Kind = "Information" | "Warning" | "Error";
type Items = string[] | [vscode.MessageOptions, ...string[]];

let words: Pick<Localizer, "t"> | null = null;

/** The language of the button a long text gets: the extension's, set once as it starts. */
export function sayIn(l10n: Pick<Localizer, "t">): void {
  words = l10n;
}

/** Shows `text` with the caller's buttons and answers the one that was pressed. */
async function show(kind: Kind, text: string, ...items: Items): Promise<string | undefined> {
  const [first, ...rest] = items;
  // A dialog wraps by itself, between Korean words too.
  if (typeof first === "object")
    return vscode.window[`show${kind}Message`](text, first, ...(rest as string[]));
  if (first !== undefined)
    return vscode.window[`show${kind}Message`](keepWords(text), ...(items as string[]));
  if (columns(text) <= LINE) return vscode.window[`show${kind}Message`](text);
  await vscode.window[`show${kind}Message`](keepWords(text), words?.t("common.ok") ?? "OK");
  return undefined;
}

export const notify = {
  info: (text: string, ...items: Items) => show("Information", text, ...items),
  warning: (text: string, ...items: Items) => show("Warning", text, ...items),
  error: (text: string, ...items: Items) => show("Error", text, ...items),
};
