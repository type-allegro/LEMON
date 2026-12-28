// The licenses of what LEMON is made of (docs/desktop.md section 14.4): the text of
// scripts/notices.mjs, which lies beside the packaged program. A checkout has it made.
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { outputOf } from "../background.ts";

export interface LicensesOptions {
  packaged: boolean;
  /** The program that runs; Electron runs a script when it is told to. */
  execPath: string;
  /** The folder of the app. */
  appPath: string;
  platform?: NodeJS.Platform;
}

const MAKE_MS = 60_000;
const MOST = 64 * 1024 * 1024;

const made = ({ execPath, appPath }: LicensesOptions): Promise<string> =>
  outputOf(execPath, [join(appPath, "scripts", "notices.mjs")], {
    cwd: appPath,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    maxBuffer: MOST,
    timeout: MAKE_MS,
  });

/** Without that text, as in a checkout without cargo, it is the license of LEMON alone. */
export async function licensesOf(options: LicensesOptions): Promise<string> {
  const { packaged, execPath, appPath, platform = process.platform } = options;
  // In a bundle of macOS only programs may lie beside the program (section 18.5).
  const beside =
    platform === "darwin" ? join(dirname(execPath), "..", "Resources") : dirname(execPath);
  try {
    return packaged
      ? await readFile(join(beside, "THIRD-PARTY-NOTICES.txt"), "utf8")
      : await made(options);
  } catch {
    return readFile(join(appPath, "LICENSE.txt"), "utf8").catch(() => "");
  }
}
