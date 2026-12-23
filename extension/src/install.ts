// Copy the bundled host binary to <root>/bin (docs/extension.md section 3).
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { installedBinary, type Platform } from "./paths";

export interface InstallOptions {
  /** `extension/bin/<target>/lemon-host[.exe]`, or null when this system has none. */
  bundled: string | null;
  root: string;
  version: string;
  platform: Platform;
  log: (line: string) => void;
  /** Ask a running host to stop, so that its binary can be replaced (Windows). */
  shutdown: () => Promise<void>;
  rename?: (from: string, to: string) => Promise<void>;
  wait?: (ms: number) => Promise<void>;
  /** How long to retry the rename after the shutdown. Default 3000. */
  retryMs?: number;
  /**
   * `lemon.hostPath` is a development binary that gets rebuilt without a version change: copy it
   * again when it differs in size or is newer than the installed copy.
   */
  followSource?: boolean;
}

export type InstallAction = "kept" | "copied" | "missing" | "failed";

export interface InstallResult {
  binary: string;
  action: InstallAction;
  /** The `lemon` command (section 21.1) next to it: written, already there, or not written. */
  cli?: "written" | "kept" | "failed";
}

/** `<root>/bin/lemon[.exe]`: the host binary under the name of the `lemon` command (section 2.2). */
export function installedCli(root: string, platform: Platform): string {
  return join(root, "bin", platform === "win32" ? "lemon.exe" : "lemon");
}

async function changedSince(source: string, copy: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([stat(source), stat(copy)]);
    return a.size !== b.size || a.mtimeMs > b.mtimeMs;
  } catch {
    return true;
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Makes `<root>/bin/lemon[.exe]` a copy of the installed host binary: written to a temporary name
 * in the same folder, then renamed. A `lemon` that is running (Windows) keeps the old copy.
 */
async function installCli(
  options: InstallOptions,
  binary: string,
  replace: boolean,
): Promise<"written" | "kept" | "failed"> {
  const { root, platform, log } = options;
  const cli = installedCli(root, platform);
  if (!replace && (await exists(cli))) return "kept";
  const staged = `${cli}.${process.pid}.tmp`;
  try {
    await copyFile(binary, staged);
    if (platform !== "win32") await chmod(staged, 0o755);
    await (options.rename ?? rename)(staged, cli);
    return "written";
  } catch (error) {
    await unlink(staged).catch(() => undefined);
    log(
      `The lemon command could not be written: ${error instanceof Error ? error.message : String(error)}`,
    );
    return "failed";
  }
}

/** Make `<root>/bin/lemon-host` match the bundled binary. Never throws. */
export async function installBinary(options: InstallOptions): Promise<InstallResult> {
  const { root, version, platform, log } = options;
  const binary = installedBinary(root, platform);
  const dir = join(root, "bin");
  const versionFile = join(dir, "version");
  const move = options.rename ?? rename;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let temp: string | null = null;
  try {
    if (!options.bundled || !(await exists(options.bundled))) {
      return { binary, action: "missing" };
    }
    const installed = await exists(binary);
    let current: string | null = null;
    try {
      current = (await readFile(versionFile, "utf8")).trim();
    } catch {
      current = null;
    }
    if (
      installed &&
      current === version &&
      !(options.followSource && (await changedSince(options.bundled, binary)))
    ) {
      return { binary, action: "kept", cli: await installCli(options, binary, false) };
    }

    await mkdir(dir, { recursive: true, mode: 0o700 });
    const staged = `${binary}.${process.pid}.tmp`;
    temp = staged;
    await copyFile(options.bundled, staged);
    if (platform !== "win32") await chmod(staged, 0o755);
    try {
      await move(staged, binary);
    } catch (first) {
      const code = (first as NodeJS.ErrnoException).code ?? "";
      if (platform !== "win32" || !BUSY.has(code)) throw first;
      log("The host program is in use. Asking the running host to stop.");
      await options.shutdown().catch(() => undefined);
      const end = Date.now() + (options.retryMs ?? 3000);
      let moved = false;
      while (!moved) {
        await wait(250);
        try {
          await move(staged, binary);
          moved = true;
        } catch {
          if (Date.now() >= end) break;
        }
      }
      if (!moved) {
        await unlink(staged).catch(() => undefined);
        log("The host program could not be replaced. Keeping the old one.");
        return { binary, action: "failed" };
      }
    }
    const versionTemp = `${versionFile}.${process.pid}.tmp`;
    await writeFile(versionTemp, version + "\n");
    await move(versionTemp, versionFile);
    log(`Installed the LEMON host program ${version}.`);
    return { binary, action: "copied", cli: await installCli(options, binary, true) };
  } catch (error) {
    if (temp) await unlink(temp).catch(() => undefined);
    log(
      `The host program could not be installed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { binary, action: "failed" };
  }
}
