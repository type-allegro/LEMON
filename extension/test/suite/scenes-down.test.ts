// Scenes with the host not running (docs/extension.md sections 6.7, 6.10 and 12.8): the session
// window, the Project Map tab and the Changes tab under the host notice, with the status bar item
// `LEMON: host not running`, in dark, light and hc, in English and Korean. The host cannot answer for the whole run: `lemon.hostPath` names a script
// that is no host and exits at once. LEMON runs a script where it is and never installs it in
// <root>/bin, so it stops no host to replace a program and has no real host to start: whatever the
// scene starts ends by itself, also when the scene fails, and the run's own host keeps its root
// until tests/ext/vscode.mjs stops it. (A native program in its place made LEMON ask the run's
// host to stop so that its copy in <root>/bin could be replaced; when the copy failed LEMON kept
// the real one and started it with `serve`, and that host outlived the run, which now fails.)
// Nothing is put back: this VS Code ends with the run (./scenes.ts).
import * as assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { freshWindow, folder, pageHas, shootScenes, until, type Scene } from "./scenes";

export const suite = "scenes-down";

let ws = "";
/** The notice alone, of a page with nothing to show (extension/webview/HostNotice.tsx). */
const NOTICE = ".host-notice-alone";

export const scenes: Scene[] = [
  {
    name: "host-down-window",
    views: ["session"],
    show: async (lemon) => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await freshWindow(lemon);
      await pageHas(lemon, "session", NOTICE);
    },
  },
  {
    name: "host-down-map",
    views: ["map"],
    show: async (lemon) => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      assert.ok(lemon.map.open({ workspace: ws }), "the Project Map tab opens");
      const message = await until(
        "the Project Map to answer",
        () => lemon.map.lastMessage(ws) ?? undefined,
      );
      console.log(`       the Project Map with the host down says ${message.type}`);
      await pageHas(lemon, "map", NOTICE);
    },
  },
  {
    // One LEMON tab besides the map (G8-HOSTDOWN-1): opened while the host is down, it has nothing
    // to show, so the host notice stands alone in place of an empty list.
    name: "host-down-changes",
    views: ["changes"],
    show: async (lemon) => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await vscode.commands.executeCommand("lemon.openChanges", {
        workspace: ws,
        scope: { session: 1 },
      });
      await until("the Changes tab open", () =>
        vscode.window.tabGroups.all
          .flatMap((group) => group.tabs)
          .some(
            (tab) =>
              tab.input instanceof vscode.TabInputWebview &&
              tab.input.viewType.endsWith("lemon.changes"),
          )
          ? true
          : undefined,
      );
      await pageHas(lemon, "changes", NOTICE);
    },
  },
];

export const tests: [string, () => Promise<void>][] = [
  [
    "scenes with the host not running: the session window, the Project Map and the Changes tab",
    async () => {
      await shootScenes(scenes, async (lemon) => {
        ws = (await folder(lemon)).id ?? "";
        assert.ok(ws, "workspace id");
        // A program that is no host: LEMON runs it as its `client`, and it ends at once without an
        // answer to `hello` and with an exit code that does not ask for `serve`, as whoami.exe did
        // before. (A path that names no file left the service connecting.) It is written in the
        // run's temporary folder, which leaves with the run.
        const notAHost = join(tmpdir(), "not-a-host.mjs");
        writeFileSync(
          notAHost,
          ['process.stderr.write("This is not a LEMON host.\\n");', "process.exit(1);", ""].join(
            "\n",
          ),
        );
        await vscode.workspace
          .getConfiguration("lemon")
          .update("hostPath", notAHost, vscode.ConfigurationTarget.Global);
        await until("the host unreachable", () =>
          lemon.service.status === "unreachable" ? true : undefined,
        );
      });
    },
  ],
];
