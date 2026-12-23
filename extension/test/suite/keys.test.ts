// The VS Code suite of LEMON's keys beside VS Code's own (docs/extension.md section 6.10): the key
// that opens LEMON from anywhere reaches it from a focused terminal, whose shell gets the keys VS
// Code does not know, and a key of the session window stays with Quick Open while that is on top.
// Real key presses need X11 (./session.test.ts); elsewhere the settings behind them are read.
import * as assert from "node:assert/strict";
import * as vscode from "vscode";
import { pressKey } from "./session.test";
import { lemonApi, waitFor } from "./window.test";

export const suite = "real";

const SKIP = "commandsToSkipShell";
const OPEN = "lemon.openSessionWindow";
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const tests: [string, () => Promise<void>][] = [
  [
    "W3 ctrl+alt+l opens LEMON from a focused terminal, also with a list of the person's own that names it",
    async () => {
      const lemon = await lemonApi();
      const config = () => vscode.workspace.getConfiguration("terminal.integrated");
      const before = config().inspect(SKIP)?.globalValue;
      assert.deepEqual(config().get(SKIP), [OPEN], "LEMON's command is in the list by default");
      const terminal = vscode.window.createTerminal({ name: "LEMON keys" });
      const fromTerminal = async (what: string) => {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        await waitFor("the window closed", () => (lemon.window.isOpen ? undefined : true));
        terminal.show(false);
        await waitFor("the terminal", () =>
          vscode.window.activeTerminal === terminal ? true : undefined,
        );
        await vscode.commands.executeCommand("workbench.action.terminal.focus");
        await sleep(1000);
        await pressKey("ctrl+alt+l");
        await waitFor(what, () => (lemon.window.isReady ? true : undefined));
      };
      try {
        if (process.platform !== "linux") return;
        await fromTerminal("LEMON open from the terminal");
        // The person's list takes the default's place, as VS Code does with every list.
        const own = [OPEN, "workbench.action.toggleZenMode"];
        await config().update(SKIP, own, vscode.ConfigurationTarget.Global);
        assert.deepEqual(config().get(SKIP), own);
        await fromTerminal("LEMON open beside the person's own list");
      } finally {
        await config().update(SKIP, before, vscode.ConfigurationTarget.Global);
        terminal.dispose();
      }
    },
  ],
  [
    "Quick Open keeps ctrl+enter while the session window is behind it: the file opens to the side",
    async () => {
      if (process.platform !== "linux") return;
      const lemon = await lemonApi();
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      lemon.window.open();
      await waitFor("the session window", () => (lemon.window.isReady ? true : undefined));
      await lemon.window.painted();
      await vscode.commands.executeCommand("workbench.action.quickOpen", "README.md");
      await sleep(1500);
      await pressKey("ctrl+Return");
      const editor = await waitFor("README.md in an editor", () =>
        vscode.window.visibleTextEditors.find((each) =>
          each.document.fileName.endsWith("README.md"),
        ),
      );
      assert.notEqual(editor.viewColumn, vscode.ViewColumn.One, "beside the session window");
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    },
  ],
];
