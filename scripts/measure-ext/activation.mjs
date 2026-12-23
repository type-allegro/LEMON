// N2, activation (docs/extension.md section 25): the extension logs `activated in <ms>` from the
// start of `activate()` to its return, without the host start. The release VSIX is installed into
// a VS Code of its own folders and the window is started 10 times, each time on fresh user data and
// a fresh journal root; the number is the maximum of the 10 logged values, under 300 ms.
import "./prelude.mjs";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { makeRepo, removeTree, scratch } from "../../tests/ext/support/index.mjs";
import { windowArgs, windowFolders, findCodeCli } from "./code.mjs";
import { repo, sleep, summary, waitFor } from "./env.mjs";
import { killWindow } from "./processes.mjs";

export const N2_TARGET_MS = 300;
export const N2_RUNS = 10;

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else yield path;
  }
}

/** The milliseconds of the line `LEMON activated in <ms> ms.` in the output channel's log file. */
function loggedActivation(userData) {
  const logs = join(userData, "logs");
  if (!existsSync(logs)) return null;
  for (const path of files(logs)) {
    if (!/-LEMON\.log$/.test(path)) continue;
    const match = /LEMON activated in ([0-9.]+) ms\./.exec(readFileSync(path, "utf8"));
    if (match) return Number(match[1]);
  }
  return null;
}

export async function measureActivation({ vscode, vsix, runs = N2_RUNS }) {
  if (!vscode) throw new Error("VS Code is not installed here (set LEMON_VSCODE).");
  const file = vsix;
  const cli = findCodeCli(vscode);
  const { dir: work, repo: workspace } = makeRepo();
  const installRoot = scratch("activation");
  const installed = windowFolders(installRoot, {});
  try {
    const install = spawnSync(
      cli,
      [
        "--extensions-dir",
        installed.extensions,
        "--user-data-dir",
        installed.userData,
        "--install-extension",
        file,
        "--force",
      ],
      {
        encoding: "utf8",
        env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
        shell: process.platform === "win32",
      },
    );
    if (install.status !== 0) {
      throw new Error(`Installing the VSIX failed: ${install.stdout}${install.stderr}`);
    }
    const samples = [];
    for (let i = 0; i < runs; i++) {
      const base = scratch("activation-run");
      // Fresh user data and a fresh journal root; the installed extension is shared.
      const folders = windowFolders(base, {});
      folders.extensions = installed.extensions;
      let child = null;
      try {
        child = spawn(vscode, [workspace, ...windowArgs(folders)], {
          detached: process.platform !== "win32",
          stdio: "ignore",
          windowsHide: true,
          env: { ...process.env, LEMON_EXTERNAL_PROVIDERS: "off" },
        });
        const ms = await waitFor(() => loggedActivation(folders.userData) ?? false, {
          timeout: 60_000,
          interval: 100,
          label: "the extension to log its activation",
        });
        samples.push(ms);
      } finally {
        // The window, and the host the extension started (its root is in this folder).
        await killWindow(base);
        await sleep(200);
        removeTree(base);
      }
    }
    const bytes = readFileSync(file);
    return {
      runs,
      vsix: {
        path: file.startsWith(repo) ? file.slice(repo.length + 1) : file,
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
      samplesMs: samples,
      stats: summary(samples),
      value: Math.max(...samples),
      pass: Math.max(...samples) < N2_TARGET_MS,
    };
  } finally {
    await killWindow(installRoot).catch(() => undefined);
    removeTree(installRoot);
    removeTree(work);
  }
}
