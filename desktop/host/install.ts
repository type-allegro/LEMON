// Copy the bundled host binary to <root>/bin (docs/desktop.md section 3.3).
import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import {
  chmod,
  constants,
  copyFile,
  link,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { isHeld, patiently } from "../files.ts";
import { installedBinary, type Platform } from "./paths.ts";
import { compareVersions } from "./version.ts";

/** The host a window came with. */
export interface Bundled {
  /** `resources/bin/lemonade-host[.exe]`, or null when this system has none. */
  bundled: string | null;
  root: string;
  version: string;
}

export interface InstallOptions extends Bundled {
  platform: Platform;
  log: (line: string) => void;
  /** Ask a running host to stop, when its binary cannot be replaced otherwise (Windows). */
  shutdown: () => Promise<void>;
  rename?: (from: string, to: string) => Promise<void>;
  link?: (from: string, to: string) => Promise<void>;
  wait?: (ms: number) => Promise<void>;
  /** How long to wait for a held file, and to retry the rename after the shutdown. Default 3000. */
  retryMs?: number;
}

/** `newer`: a newer host is installed, which an older window never replaces. */
export type InstallAction = "kept" | "copied" | "newer" | "missing" | "failed";

export interface InstallResult {
  binary: string;
  action: InstallAction;
  /** The `lemonade` command (section 21.1) next to it: written, already there, or not written. */
  cli?: "written" | "kept" | "failed";
}

/** `<root>/bin/lemonade[.exe]`: the host binary under the name of the `lemonade` command (section 2.2). */
export function installedCli(root: string, platform: Platform): string {
  return join(root, "bin", platform === "win32" ? "lemonade.exe" : "lemonade");
}

const versionFile = (root: string) => join(root, "bin", "version");

/** Does `work`, which waits for a file that another program holds. */
const held = <T>(options: InstallOptions, work: () => Promise<T>): Promise<T> =>
  patiently(work, {
    platform: options.platform,
    ms: options.retryMs ?? 3000,
    wait: options.wait,
  });

/**
 * The version of the installed host, as `<root>/bin/version` has it in its first line. A file that
 * stays held is no answer: a newer host may be there.
 */
async function installedIn(options: InstallOptions): Promise<string | null> {
  const file = versionFile(options.root);
  try {
    const [version = ""] = (await held(options, () => readFile(file, "utf8"))).split("\n");
    return version.trim() || null;
  } catch (error) {
    if (isHeld(error, options.platform)) throw error;
    return null;
  }
}

/**
 * Which build a program is, as the host says it of itself in `hello`: the size and the time of its
 * file, to the next millisecond. Two builds can have one version. Null when the file cannot be read.
 */
export function buildOf(file: string): string | null {
  try {
    const { size, mtimeMs } = statSync(file);
    return `${size} ${Math.round(mtimeMs)}`;
  } catch {
    return null;
  }
}

/**
 * Copies a program with its time, so that the copy is the same build. `mode` as for `copyFile`. Its
 * bytes are on the disk before it gets its name: a computer that loses its power then can keep the
 * size and the time of a file without what is in it, and that would stay the installed build.
 */
async function copyBuild(
  options: InstallOptions,
  from: string,
  to: string,
  mode = 0,
): Promise<void> {
  await held(options, () => copyFile(from, to, mode));
  if (options.platform !== "win32") await chmod(to, 0o755);
  const at = new Date(Math.round((await stat(from)).mtimeMs));
  const copy = await held(options, () => open(to, "r+"));
  try {
    await copy.utimes(at, at);
    await copy.sync();
  } finally {
    await copy.close();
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

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));
const waitOf = ({ wait }: InstallOptions) =>
  wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

/** A name beside `path` that nobody else has: two windows can install at the same moment. */
const beside = (path: string, end: string) => `${path}.${randomBytes(6).toString("hex")}.${end}`;

/** Deletes a file of `beside` that nobody needs any more. One that stays goes later (`sweep`). */
const drop = ({ platform, wait }: InstallOptions, staged: string): Promise<void> =>
  patiently(() => unlink(staged), { platform, wait }).catch(() => undefined);

/**
 * Returns when nobody holds the new program. An error without a code says that somebody still does:
 * the running host has no part in it.
 */
async function isFree(options: InstallOptions, staged: string): Promise<void> {
  try {
    await held(options, async () => (await open(staged, "r+")).close());
  } catch (error) {
    throw new Error(`Another program holds the new one: ${said(error)}`);
  }
}

/**
 * Puts `staged` in the place of `target`. Windows does not write over a program that runs, but lets
 * it have another name: the tools of an open conversation and a hook that waits run on from there,
 * and the next window deletes it. False when `isThere` says that another window did it first: then
 * the program that runs is the new one.
 */
async function put(
  options: InstallOptions,
  staged: string,
  target: string,
  isThere: () => Promise<boolean> = async () => false,
): Promise<boolean> {
  const move = options.rename ?? rename;
  try {
    await move(staged, target);
  } catch (error) {
    if (!isHeld(error, options.platform)) throw error;
    if (await isThere()) {
      await drop(options, staged);
      return false;
    }
    // It can be the new program that is held: until it is free the old one keeps its place.
    await isFree(options, staged);
    if (!(await exists(target))) {
      await move(staged, target);
      return true;
    }
    const aside = beside(target, "old");
    try {
      await move(target, aside);
    } catch {
      // What cannot even have another name is told as it began.
      throw error;
    }
    try {
      await move(staged, target);
    } catch (second) {
      await bringBack(options, aside, target);
      throw second;
    }
    await unlink(aside).catch(() => undefined);
  }
  return true;
}

const isDone = (work: Promise<void>) =>
  work.then(
    () => true,
    () => false,
  );
/**
 * Puts the program of `from` at `to` as well, where nothing stands: by a link, which has it there whole
 * at once, or by a copy where there are no links. False when neither can be, also when another window put
 * one there meanwhile.
 */
const placeNew = async (options: InstallOptions, from: string, to: string) =>
  (await isDone((options.link ?? link)(from, to))) ||
  (await isDone(copyBuild(options, from, to, constants.COPYFILE_EXCL)));

/**
 * Something has to stand at `target`: a hook that runs now starts it. A link and a new file fail
 * where the program of another window stands by now, while another name would replace it.
 */
async function bringBack(options: InstallOptions, aside: string, target: string): Promise<void> {
  for (let left = 20; left > 0 && !(await exists(target)); left--) {
    if (await placeNew(options, aside, target)) await unlink(aside).catch(() => undefined);
    else await waitOf(options)(100);
  }
}

/** No install takes this long: what it left under a temporary name is of one that was killed. */
const LEFT_MS = 10 * 60_000;

/**
 * Deletes the programs that ran on under another name, as far as they have ended, and what an install
 * did not finish. The time a program has is that of its build, so the last change of the file counts.
 */
async function sweep(dir: string): Promise<void> {
  const names = await readdir(dir).catch(() => []);
  const goes = async (name: string) => {
    const file = join(dir, name);
    const isLeft =
      /^(lemonade(-host)?(\.exe)?|version)\.[0-9a-f.]+\.tmp$/.test(name) &&
      Date.now() - (await stat(file)).ctimeMs > LEFT_MS;
    if (isLeft || /^lemonade(-host)?\.exe\.[0-9a-f.]+\.old$/.test(name)) await unlink(file);
  };
  await Promise.all(names.map((name) => goes(name).catch(() => undefined)));
}

/**
 * Makes `<root>/bin/lemonade[.exe]` a copy of the installed host binary: written to a temporary name
 * in the same folder, then renamed. One that could not be replaced is another build, which the next
 * start finds and replaces. `replace`: the binary is a new one.
 */
async function installCli(
  options: InstallOptions,
  binary: string,
  replace: boolean,
): Promise<"written" | "kept" | "failed"> {
  const { root, platform, log } = options;
  const cli = installedCli(root, platform);
  const staged = beside(cli, "tmp");
  try {
    if (!replace && buildOf(cli) === buildOf(binary)) return "kept";
    await copyBuild(options, binary, staged);
    await put(options, staged, cli);
    return "written";
  } catch (error) {
    await drop(options, staged);
    log(`The lemonade command could not be written: ${said(error)}`);
    return "failed";
  }
}

/** Make `<root>/bin/lemonade-host` match the bundled binary. Never throws. */
export async function installBinary(options: InstallOptions): Promise<InstallResult> {
  const { bundled, root, version, platform, log } = options;
  const binary = installedBinary(root, platform);
  const dir = join(root, "bin");
  let temp: string | null = null;
  const writeVersion = async () => {
    const staged = beside(versionFile(root), "tmp");
    try {
      await writeFile(staged, `${version}\n`);
      await held(options, () => (options.rename ?? rename)(staged, versionFile(root)));
    } catch (error) {
      await drop(options, staged);
      throw error;
    }
  };
  try {
    if (!bundled || !(await exists(bundled))) return { binary, action: "missing" };
    const [there, installed] = [await exists(binary), await installedIn(options)];
    if (there && installed && compareVersions(installed, version) > 0) {
      return { binary, action: "newer" };
    }
    await sweep(dir);
    const build = buildOf(bundled);
    const isThis = async () => buildOf(binary) === build;
    const kept = async (): Promise<InstallResult> => ({
      binary,
      action: "kept",
      cli: await installCli(options, binary, false),
    });
    if (await isThis()) {
      // A window that ended between the two files left the program alone.
      if (installed !== version) await writeVersion();
      return await kept();
    }

    await mkdir(dir, { recursive: true, mode: 0o700 });
    const staged = beside(binary, "tmp");
    temp = staged;
    await copyBuild(options, bundled, staged);
    try {
      if (!(await put(options, staged, binary, isThis))) return await kept();
    } catch (first) {
      if (!isHeld(first, platform)) throw first;
      log("The host program is in use. Asking the running host to stop.");
      await options.shutdown().catch(() => undefined);
      const end = Date.now() + (options.retryMs ?? 3000);
      let isOurs: boolean | null = null;
      while (isOurs === null) {
        await waitOf(options)(250);
        try {
          isOurs = await put(options, staged, binary, isThis);
        } catch {
          if (Date.now() >= end) break;
        }
      }
      if (isOurs === false) return await kept();
      if (isOurs === null) {
        // Not even the old one may be there any more.
        const isPlaced = await placeNew(options, staged, binary);
        await drop(options, staged);
        if (!isPlaced) {
          if (await isThis()) return await kept();
          log("The host program could not be replaced. Keeping the old one.");
          return { binary, action: "failed" };
        }
      }
    }
    await writeVersion();
    log(`Installed the LEMON host program ${version}.`);
    return { binary, action: "copied", cli: await installCli(options, binary, true) };
  } catch (error) {
    if (temp) await drop(options, temp);
    log(`The host program could not be installed: ${said(error)}`);
    return { binary, action: "failed" };
  }
}
