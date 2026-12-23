// The `lemon` command (docs/extension.md section 21.1): `LEMON: Put the lemon Command on PATH` adds
// <root>/bin to PATH in VS Code terminals through the extension's `EnvironmentVariableCollection`
// (prepend, persistent), with LEMON_ROOT while the setting `lemon.root` is set, and shows the
// absolute path of the command for other shells.
import { stat } from "node:fs/promises";
import * as nodePath from "node:path";
import * as vscode from "vscode";
import type { Lemon } from "./extension";
import { notify } from "./notify";

export const CLI_COMMANDS = ["lemon.installCli"] as const;

type MutatorOptions = { applyAtProcessCreation?: boolean; applyAtShellIntegration?: boolean };

/** The part of `vscode.EnvironmentVariableCollection` this command uses. */
export interface PathCollection {
  persistent: boolean;
  description: string | vscode.MarkdownString | undefined;
  get(variable: string): unknown;
  prepend(variable: string, value: string, options?: MutatorOptions): void;
  replace(variable: string, value: string, options?: MutatorOptions): void;
  delete(variable: string): void;
}

export interface CliEnvironment {
  collection: PathCollection;
  /** The data folder: `<root>/bin` is what goes on PATH. */
  root: string;
  /** Whether the setting `lemon.root` names the data folder. */
  rootIsSet: boolean;
  platform: NodeJS.Platform;
}

export interface InstallCliDeps extends CliEnvironment {
  /** The English-or-Korean text of a message of `extension/l10n/src/cli.*.json`. */
  t(key: string, args?: Record<string, string | number>): string;
  exists(path: string): Promise<boolean>;
  /** Shows a message with one button; resolves with the button when it was chosen. */
  show(message: string, button: string): Promise<string | undefined>;
  copy(text: string): Promise<void>;
}

/** `<root>/bin`: the folder that holds `lemon` and `lemon-host` (section 2.2). */
export function cliFolder(root: string, platform: NodeJS.Platform): string {
  return (platform === "win32" ? nodePath.win32 : nodePath.posix).join(root, "bin");
}

/** The absolute path of the `lemon` command. */
export function cliPath(root: string, platform: NodeJS.Platform): string {
  const name = platform === "win32" ? "lemon.exe" : "lemon";
  return (platform === "win32" ? nodePath.win32 : nodePath.posix).join(
    cliFolder(root, platform),
    name,
  );
}

/**
 * What a terminal needs so that `lemon` asks the host the window asks: `<root>/bin` before PATH,
 * and LEMON_ROOT while `lemon.root` is set. Without the setting the command takes the root from
 * its own place, or from the LEMON_ROOT that VS Code itself was started with.
 */
function setEnvironment({ collection, root, rootIsSet, platform }: CliEnvironment): void {
  const options = { applyAtProcessCreation: true, applyAtShellIntegration: true };
  const separator = platform === "win32" ? ";" : ":";
  collection.prepend("PATH", cliFolder(root, platform) + separator, options);
  if (rootIsSet) collection.replace("LEMON_ROOT", root, options);
  else collection.delete("LEMON_ROOT");
}

/**
 * Brings what an earlier `lemon.installCli` put into terminals up to the root of now (the
 * collection outlives the window). Does nothing when the command was never put on PATH.
 */
export function syncCli(environment: CliEnvironment): void {
  if (environment.collection.get("PATH") !== undefined) setEnvironment(environment);
}

/**
 * Prepends `<root>/bin` to PATH of every terminal VS Code opens from now on, persistently, and
 * tells where the command is. Returns the absolute path of the command.
 */
export async function installCli(deps: InstallCliDeps): Promise<string> {
  const { collection, root, platform, t } = deps;
  const command = cliPath(root, platform);
  collection.persistent = true;
  collection.description = t("cli.pathDescription");
  setEnvironment(deps);
  const installed = await deps.exists(command);
  const message = installed
    ? t("cli.pathAdded", { path: command })
    : t("cli.pathAddedNotInstalled", { path: command });
  if ((await deps.show(message, t("cli.copyPath"))) === t("cli.copyPath")) {
    await deps.copy(command);
  }
  return command;
}

export function registerCli(lemon: Lemon): vscode.Disposable[] {
  const environment = (): CliEnvironment => ({
    collection: lemon.context.environmentVariableCollection,
    // Read anew: after a change of the setting, the service takes the new root a moment later.
    root: lemon.service.currentRoot(),
    rootIsSet: vscode.workspace.getConfiguration("lemon").get<string>("root", "").trim() !== "",
    platform: process.platform,
  });
  syncCli(environment());
  return [
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("lemon.root")) syncCli(environment());
    }),
    vscode.commands.registerCommand("lemon.installCli", async () => {
      await installCli({
        ...environment(),
        t: (key, args) => lemon.l10n.t(key, args),
        exists: (path) =>
          stat(path).then(
            () => true,
            () => false,
          ),
        show: async (message, button) => (await notify.info(message, button)) ?? undefined,
        copy: (text) => Promise.resolve(vscode.env.clipboard.writeText(text)),
      });
    }),
  ];
}
