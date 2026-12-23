// The icons of LEMON's editor tabs (docs/extension.md section 6.10). VS Code draws a tab's icon as
// a picture, where `currentColor` is black: on a dark or a high contrast tab nobody saw it
// (G8-DESIGN-7 P1-4). Each icon is two files of one drawing in the two fixed grays VS Code gives
// its own icons; VS Code takes `dark` for the dark and the dark high contrast themes, `light` for
// the light and the light high contrast ones.
import * as vscode from "vscode";

/** `lemon`: every LEMON tab; `map`: the Project Map. */
export type TabIcon = "lemon" | "map";

/** The `iconPath` of a LEMON editor tab. */
export function tabIcon(
  extensionUri: vscode.Uri,
  name: TabIcon = "lemon",
): { light: vscode.Uri; dark: vscode.Uri } {
  const file = (theme: "light" | "dark") =>
    vscode.Uri.joinPath(extensionUri, "media", `${name}-tab-${theme}.svg`);
  return { light: file("light"), dark: file("dark") };
}
