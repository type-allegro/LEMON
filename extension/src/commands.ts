// The commands of the trees, the editor features and the session window that act on the journal.
// Connect and Disconnect are ./connect/index.ts (section 4.14).
import * as vscode from "vscode";
import type { Actions } from "./actions";
import type { L10n } from "./l10n";
import type { Log } from "./log";
import { notify } from "./notify";
import type { LemonService } from "./service";

export function registerCommands(
  actions: Actions,
  service: LemonService,
  log: Log,
  l10n: L10n,
): vscode.Disposable[] {
  const add = (id: string, run: (...args: unknown[]) => unknown) =>
    vscode.commands.registerCommand(id, async (...args: unknown[]) => {
      try {
        await run(...args);
      } catch (error) {
        log.line(`${id} failed: ${error instanceof Error ? error.message : String(error)}`);
        void notify.error(
          `LEMON: ${error instanceof Error ? error.message : l10n.t("common.commandFailed")}`,
        );
      }
    });
  return [
    add("lemon.openEpisode", (arg) => actions.openEpisode(arg)),
    add("lemon.whyChanged", (arg) => actions.whyChanged(arg)),
    add("lemon.showDiff", (arg, workspace) =>
      actions.showDiff(arg, typeof workspace === "string" ? workspace : undefined),
    ),
    add("lemon.confirmDecision", (arg) => actions.confirmDecision(arg)),
    add("lemon.replaceDecision", (arg) => actions.replaceDecision(arg)),
    add("lemon.retireDecision", (arg) => actions.retireDecision(arg)),
    add("lemon.recordDecision", () => actions.recordDecision()),
    add("lemon.refresh", () => service.pollNow()),
    add("lemon.toggleRecording", async () => {
      const paused = await service.togglePaused();
      void notify.info(l10n.t(paused ? "common.recording.paused" : "common.recording.resumed"));
    }),
    add("lemon.showLog", () => log.show()),
  ];
}
