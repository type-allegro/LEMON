// Scenes of VS Code's own screens that show what LEMON contributes through its manifest (docs/
// extension.md sections 6.6 Walkthrough, 6.12 and 6.13 Contributions): the Get started walkthrough
// and the settings of the extension. Their texts come from package.nls.json or
// package.nls.ko.json by VS Code's display language, not by `lemon.language`. The Korean ones need
// VS Code's Korean language pack: `--locale=ko` without it leaves VS Code (and so the manifest)
// in English, and the pack cannot be installed in a run without a network (finding in the report).
import { setTimeout as delay } from "node:timers/promises";
import * as vscode from "vscode";
import type { LemonApi } from "../../src/extension";
import { hostBinary, until, type Scene } from "./scenes";
import type { ShotLanguage } from "./shots";

const EXTENSION = "type-allegro.lemon-vscode";

/**
 * Sets or clears `lemon.hostPath` and waits until LEMON is connected again. In the test window it
 * holds the path of the host this checkout built, which no person's settings show (F15): without it
 * LEMON runs the program installed in `<root>/bin`, as on a person's computer.
 */
async function hostPath(lemon: LemonApi, path: string | undefined): Promise<void> {
  await vscode.workspace
    .getConfiguration("lemon")
    .update("hostPath", path, vscode.ConfigurationTarget.Global);
  await until("LEMON connected with the installed host", () =>
    lemon.service.status === "connected" && lemon.service.stateList().every((s) => s.workspace)
      ? true
      : undefined,
  );
}

export function nativeScenes(): Scene[] {
  const languages: ShotLanguage[] = [vscode.env.language.startsWith("ko") ? "ko" : "en"];
  return [
    {
      name: "walkthrough-start",
      views: [],
      languages,
      show: async () => {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await vscode.commands.executeCommand(
          "workbench.action.openWalkthrough",
          `${EXTENSION}#lemon.getStarted`,
          false,
        );
        await delay(2500);
      },
      hide: async () => {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      },
    },
    {
      name: "settings-lemon",
      views: [],
      languages,
      // The filter of the extension's gear (Settings): every setting LEMON contributes.
      show: async (lemon) => {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await hostPath(lemon, undefined);
        await vscode.commands.executeCommand("workbench.action.openSettings", `@ext:${EXTENSION}`);
        await delay(1500);
        // VS Code keeps the scroll position of the settings it closed: from the first setting.
        await vscode.commands.executeCommand("settings.action.focusSettingsList");
        await vscode.commands.executeCommand("list.focusFirst");
        await vscode.commands.executeCommand("settings.action.search");
        await delay(1000);
      },
      hide: async (lemon) => {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await hostPath(lemon, hostBinary);
      },
    },
  ];
}
